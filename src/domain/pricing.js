import { formatBRL } from '../utils/formatCurrency.js';

// Analisa o preço atual comparado ao histórico do produto
function analyzeProductPrice(product, currentPrice) {
  if (!product || !product.history || product.history.length === 0) {
    return {
      minPrice: currentPrice,
      maxPrice: currentPrice,
      avgPrice: currentPrice,
      bestStore: 'Atual',
      status: 'new',
      badgeText: 'Primeiro Registro na Base',
      badgeColor: 'bg-blue-100 text-blue-800 border-blue-200',
      recommendation: 'Preço salvo para futuras comparações inteligentes.',
      savingsVsAvg: 0
    };
  }

  const prices = product.history.map((h) => h.price);
  const minEntry = product.history.reduce((prev, curr) => (curr.price < prev.price ? curr : prev));
  const maxPrice = Math.max(...prices);
  const avgPrice = prices.reduce((a, b) => a + b, 0) / prices.length;
  const diffPercent = ((currentPrice - avgPrice) / avgPrice) * 100;

  if (currentPrice <= minEntry.price) {
    return {
      minPrice: currentPrice,
      maxPrice: Math.max(maxPrice, currentPrice),
      avgPrice,
      bestStore: 'Oferta Atual',
      status: 'best',
      badgeText: 'Menor Preço Histórico!',
      badgeColor: 'bg-emerald-100 text-emerald-800 border-emerald-300',
      recommendation: `Excelente compra! Está ${Math.abs(diffPercent).toFixed(0)}% abaixo da média dos mercados.`,
      savingsVsAvg: Math.max(0, avgPrice - currentPrice)
    };
  } else if (currentPrice <= avgPrice) {
    return {
      minPrice: minEntry.price,
      maxPrice: Math.max(maxPrice, currentPrice),
      avgPrice,
      bestStore: minEntry.store,
      status: 'good',
      badgeText: `Preço Bom (${Math.abs(diffPercent).toFixed(0)}% abaixo da média)`,
      badgeColor: 'bg-teal-100 text-teal-800 border-teal-200',
      recommendation: `Vale a pena levar. O menor histórico foi ${formatBRL(minEntry.price)} no ${minEntry.store}.`,
      savingsVsAvg: Math.max(0, avgPrice - currentPrice)
    };
  } else {
    return {
      minPrice: minEntry.price,
      maxPrice: Math.max(maxPrice, currentPrice),
      avgPrice,
      bestStore: minEntry.store,
      status: 'expensive',
      badgeText: `Caro! Mais barato no ${minEntry.store} por ${formatBRL(minEntry.price)}`,
      badgeColor: 'bg-amber-100 text-amber-900 border-amber-300',
      recommendation: `Atenção: Está ${diffPercent.toFixed(0)}% acima da média (${formatBRL(avgPrice)}). Considere comprar apenas o necessário.`,
      savingsVsAvg: 0
    };
  }
}

export { analyzeProductPrice };
