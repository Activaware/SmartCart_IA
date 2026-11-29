export async function interpretShoppingPrompt(promptText) {
  const apiKey = process.env.GEMINI_API_KEY;
  const prompt = String(promptText || '').trim();

  if (!prompt) {
    throw new Error('Informe o texto ou pedido de compras.');
  }

  const promptInstruction = `Você é o assistente de IA do SmartCart IA, um aplicativo de comparação de preços e gestão de listas de compras no Brasil.
O usuário enviou o seguinte pedido/prompt para criar uma lista de compras: "${prompt}"

Retorne APENAS um objeto JSON válido com esta estrutura exata:
{
  "title": "Título sugerido para a lista (ex: Cesta Básica, Churrasco para 5 pessoas, etc.)",
  "items": [
    { "name": "Nome do produto em português", "qty": 1, "estPrice": 10.50 }
  ]
}

Regras:
1. Se o pedido for "compras do mês", "compra semanal" ou "cesta básica", liste os produtos essenciais adequados ao período e número de pessoas informados (arroz, feijão, óleo de soja, açúcar, café, macarrão, sal, farinha, leite, molho de tomate, etc.) com quantidades proporcionais e preços estimados realistas em reais.
2. Se o pedido for "churrasco para X" ou similar, dimensione carnes, linguiça, bebidas, pão de alho, carvão e sal grosso para a quantidade de pessoas informada.
3. Se for uma receita (ex: "bolo de chocolate", "bolo de cenoura") ou itens avulsos, extraia todos os ingredientes ou produtos com quantidades e preços unitários estimados.`;

  if (apiKey) {
    const models = ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-flash-latest'];
    for (const model of models) {
      try {
        const response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(12000),
            body: JSON.stringify({
              generationConfig: {
                responseMimeType: 'application/json',
                temperature: 0.2
              },
              contents: [{
                parts: [{ text: promptInstruction }]
              }]
            })
          }
        );

        if (!response.ok) {
          const errBody = await response.text().catch(() => '');
          console.error(`Gemini (${model}) respondeu HTTP ${response.status}: ${errBody.slice(0, 200)}`);
          continue;
        }

        const data = await response.json();
        const textResponse = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (textResponse) {
          const cleaned = textResponse.replace(/```json/gi, '').replace(/```/g, '').trim();
          const parsed = JSON.parse(cleaned);
          if (parsed && parsed.title && Array.isArray(parsed.items) && parsed.items.length > 0) {
            return {
              title: String(parsed.title),
              items: parsed.items
                .map((item) => ({
                  name: String(item.name || '').trim(),
                  qty: Math.max(1, Number.parseInt(item.qty, 10) || 1),
                  estPrice: Math.max(0, Number(item.estPrice) || 10.0)
                }))
                .filter((item) => item.name)
            };
          }
        }
      } catch (err) {
        console.error(`Erro na chamada do Gemini (${model}):`, err.message);
      }
    }
  }

  // Fallback Inteligente Local caso não haja chave ou ocorra erro/rate-limit
  const lower = prompt.toLowerCase();

  if (lower.includes('churrasco')) {
    const peopleMatch = lower.match(/\d+/);
    const count = peopleMatch ? Math.max(1, parseInt(peopleMatch[0], 10)) : 5;
    return {
      title: `Churrasco para ${count} pessoas`,
      items: [
        { name: 'Carne Picanha / Alcatra (1kg)', qty: Math.max(1, Math.ceil(count * 0.4)), estPrice: 55.00 },
        { name: 'Linguiça Toscana (kg)', qty: Math.max(1, Math.ceil(count * 0.25)), estPrice: 25.00 },
        { name: 'Cerveja Lata 350ml (Pack 12 un)', qty: Math.max(1, Math.ceil(count / 2)), estPrice: 42.00 },
        { name: 'Refrigerante 2L', qty: Math.max(1, Math.ceil(count / 4)), estPrice: 9.00 },
        { name: 'Pão de Alho (un)', qty: Math.max(2, count), estPrice: 8.50 },
        { name: 'Carvão 5kg', qty: Math.max(1, Math.ceil(count / 5)), estPrice: 22.00 },
        { name: 'Sal Grosso (kg)', qty: 1, estPrice: 6.00 }
      ]
    };
  }

  if (lower.includes('cesta') || lower.includes('mês') || lower.includes('mes') || lower.includes('compras')) {
    return {
      title: 'Cesta Básica / Compras do Mês',
      items: [
        { name: 'Arroz Branco 5kg', qty: 2, estPrice: 26.90 },
        { name: 'Feijão Carioca 1kg', qty: 2, estPrice: 8.50 },
        { name: 'Óleo de Soja 900ml', qty: 2, estPrice: 7.20 },
        { name: 'Açúcar Cristal 5kg', qty: 1, estPrice: 18.00 },
        { name: 'Café em Pó 500g', qty: 2, estPrice: 19.50 },
        { name: 'Macarrão Espaguete 500g', qty: 3, estPrice: 4.80 },
        { name: 'Leite Longa Vida 1L', qty: 6, estPrice: 5.20 },
        { name: 'Sal Refinado 1kg', qty: 1, estPrice: 3.50 },
        { name: 'Farinha de Trigo 1kg', qty: 2, estPrice: 5.50 },
        { name: 'Molho de Tomate 340g', qty: 3, estPrice: 3.20 }
      ]
    };
  }

  if (lower.includes('bolo de cenoura')) {
    return {
      title: 'Ingredientes — Bolo de Cenoura',
      items: [
        { name: 'Cenoura Fresca 500g', qty: 1, estPrice: 3.99 },
        { name: 'Farinha de Trigo 1kg', qty: 1, estPrice: 5.49 },
        { name: 'Ovos Brancos 12 un', qty: 1, estPrice: 9.90 },
        { name: 'Óleo de Soja 900ml', qty: 1, estPrice: 6.79 },
        { name: 'Achocolatado Nescau 400g', qty: 1, estPrice: 8.49 }
      ]
    };
  }

  const parts = prompt
    .split(/[\n,;]+|\s+e\s+/i)
    .map((part) => part.trim())
    .filter(Boolean);

  if (parts.length > 1) {
    return {
      title: 'Lista Rápida',
      items: parts.map((name) => ({ name, qty: 1, estPrice: 10.00 }))
    };
  }

  return {
    title: prompt.length > 30 ? `${prompt.slice(0, 27)}...` : prompt,
    items: [
      { name: prompt, qty: 1, estPrice: 10.00 }
    ]
  };
}
