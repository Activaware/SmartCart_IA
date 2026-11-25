#!/usr/bin/env python3
"""Extracts item data from text-based São Paulo NFC-e consultation PDFs."""

import json
import re
import sys
from pathlib import Path

from pypdf import PdfReader


def money(value):
    value = value.strip().replace(" ", "")
    if "," in value:
        value = value.replace(".", "").replace(",", ".")
    return round(float(value), 2)


def number(value):
    value = value.strip().replace(" ", "")
    if "," in value:
        value = value.replace(".", "").replace(",", ".")
    return float(value)


def amount(pattern, text):
    match = re.search(pattern, text, re.IGNORECASE)
    return money(match.group(1)) if match else None


def parse_pdf(path):
    try:
        reader = PdfReader(str(path))
        if reader.is_encrypted:
            raise ValueError("O PDF está protegido por senha.")
        if len(reader.pages) > 10:
            raise ValueError("O PDF tem páginas demais para uma NFC-e.")
        text = "\n".join(page.extract_text() or "" for page in reader.pages)
    except Exception as exc:
        if isinstance(exc, ValueError):
            raise
        raise ValueError("Não foi possível ler este PDF.") from exc

    if not text.strip() or len(text) > 300_000:
        raise ValueError("O PDF não contém texto selecionável. Envie o PDF completo da consulta ou uma foto nítida da nota.")

    store_match = re.search(r"^\s*([^\n]+?)\s*\n\s*CNPJ\s*:", text, re.IGNORECASE | re.MULTILINE)
    cnpj_match = re.search(r"CNPJ\s*:\s*([\d./-]{14,18})", text, re.IGNORECASE)
    date_match = re.search(r"Emissão\s*:\s*(\d{2})/(\d{2})/(\d{4})", text, re.IGNORECASE)
    key_section = re.search(r"Chave\s+de\s+acesso\s*:\s*([\d\s]{44,})", text, re.IGNORECASE)
    access_key = re.sub(r"\D", "", key_section.group(1))[:44] if key_section else ""

    item_pattern = re.compile(
        r"(?P<name>[^\n]+?)\s*\(\s*Código\s*:\s*(?P<code>\d+)\s*\)\s*"
        r"(?:Vl\.\s*Total\s*)?Qtde\.\s*:\s*(?P<qty>[\d.,]+)\s+"
        r"UN\s*:\s*(?P<unit>[\wÀ-ÿ]+)\s+Vl\.\s*Unit\.\s*:\s*"
        r"(?P<price>[\d.,]+)\s+(?P<line_total>[\d.,]+)",
        re.IGNORECASE,
    )
    items = []
    for match in item_pattern.finditer(text):
        name = re.sub(r"\s+", " ", match.group("name")).strip()
        name = re.sub(r"\s*Vl\.\s*Total\s*$", "", name, flags=re.IGNORECASE)
        if not name:
            continue
        items.append({
            "name": name[:180],
            "code": match.group("code"),
            "qty": number(match.group("qty")),
            "unit": match.group("unit").upper()[:12],
            "price": money(match.group("price")),
            "lineTotal": money(match.group("line_total")),
        })

    if not items:
        raise ValueError("Não encontrei itens no formato esperado. Confira se o PDF é a consulta detalhada da NFC-e.")
    if not access_key:
        raise ValueError("Não encontrei a chave de acesso de 44 dígitos no PDF.")

    total = amount(r"Valor\s+a\s+pagar\s+R\$\s*:\s*([\d.,]+)", text)
    if total is None:
        total = amount(r"Valor\s+total\s+R\$\s*:\s*([\d.,]+)", text)
    if total is None or total <= 0:
        raise ValueError("Não encontrei o valor total da NFC-e.")

    discount = amount(r"Descontos\s+R\$\s*:\s*([\d.,]+)", text) or 0
    date = f"{date_match.group(3)}-{date_match.group(2)}-{date_match.group(1)}" if date_match else ""
    store = re.sub(r"\s+", " ", store_match.group(1)).strip() if store_match else "Estabelecimento não identificado"

    return {
        "id": access_key,
        "store": store[:120],
        "date": date,
        "total": total,
        "discount": discount,
        "cnpj": re.sub(r"\D", "", cnpj_match.group(1)) if cnpj_match else None,
        "items": items,
    }


if __name__ == "__main__":
    try:
        print(json.dumps(parse_pdf(Path(sys.argv[1])), ensure_ascii=False))
    except (ValueError, IndexError) as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=False))
