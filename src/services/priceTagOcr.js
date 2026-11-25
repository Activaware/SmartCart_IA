import { createWorker } from 'tesseract.js';

let workerPromise;

function parseAmount(value) {
  const normalized = value.replace(/\s/g, '');
  const decimal = normalized.includes(',')
    ? normalized.replace(/\./g, '').replace(',', '.')
    : normalized;
  const price = Number(decimal);
  return Number.isFinite(price) && price > 0 ? price : null;
}

function findPrices(text) {
  const currencyMatches = [...text.matchAll(/R\s*\$\s*(\d{1,3}(?:\.\d{3})*,\d{2}|\d{1,3},\d{2}|\d{1,3}\.\d{2})/gi)];
  const matches = currencyMatches.length
    ? currencyMatches.map((match) => match[1])
    : [...text.matchAll(/\b\d{1,4}[,.]\d{2}\b/g)].map((match) => match[0]);

  return [...new Set(matches.map(parseAmount).filter(Boolean))];
}

async function getWorker() {
  if (!workerPromise) {
    workerPromise = createWorker('por').catch((error) => {
      workerPromise = undefined;
      throw error;
    });
  }
  return workerPromise;
}

export async function recognizePriceTag(imageFile) {
  const worker = await getWorker();
  const { data } = await worker.recognize(imageFile);
  return {
    text: data.text.trim(),
    confidence: Math.round(data.confidence),
    candidates: findPrices(data.text)
  };
}
