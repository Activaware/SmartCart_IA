// Dados demonstrativos usados pelo protótipo.

export const INITIAL_PRODUCTS_DB = [
  {
    ean: '7896005800027',
    name: 'Café Torrado e Moído Pilão 500g',
    category: 'Mercearia',
    unit: 'un',
    history: [
      { store: 'Atacadão', price: 16.90, date: '2026-10-15' },
      { store: 'Assaí Atacadista', price: 17.49, date: '2026-11-02' },
      { store: 'Carrefour', price: 19.90, date: '2026-11-10' },
      { store: 'Pão de Açúcar', price: 21.50, date: '2026-11-18' }
    ]
  },
  {
    ean: '7891000100103',
    name: 'Leite Integral Italac 1L',
    category: 'Laticínios',
    unit: 'un',
    history: [
      { store: 'Assaí Atacadista', price: 4.39, date: '2026-10-20' },
      { store: 'Atacadão', price: 4.55, date: '2026-11-01' },
      { store: 'Carrefour', price: 4.99, date: '2026-11-12' },
      { store: 'Pão de Açúcar', price: 5.49, date: '2026-11-19' }
    ]
  },
  {
    ean: '5601037000112',
    name: 'Azeite Extra Virgem Gallo 500ml',
    category: 'Mercearia',
    unit: 'un',
    history: [
      { store: 'Atacadão', price: 38.90, date: '2026-10-12' },
      { store: 'Carrefour', price: 42.90, date: '2026-11-05' },
      { store: 'Assaí Atacadista', price: 39.80, date: '2026-11-14' },
      { store: 'Pão de Açúcar', price: 47.90, date: '2026-11-20' }
    ]
  },
  {
    ean: '7896006711117',
    name: 'Arroz Branco Tipo 1 Camil 5kg',
    category: 'Grãos',
    unit: 'pct',
    history: [
      { store: 'Assaí Atacadista', price: 25.90, date: '2026-10-28' },
      { store: 'Atacadão', price: 26.50, date: '2026-11-04' },
      { store: 'Carrefour', price: 28.90, date: '2026-11-15' },
      { store: 'Pão de Açúcar', price: 31.90, date: '2026-11-21' }
    ]
  },
  {
    ean: '7896006744115',
    name: 'Feijão Carioca Camil 1kg',
    category: 'Grãos',
    unit: 'pct',
    history: [
      { store: 'Atacadão', price: 6.89, date: '2026-10-18' },
      { store: 'Assaí Atacadista', price: 7.19, date: '2026-11-08' },
      { store: 'Carrefour', price: 8.29, date: '2026-11-16' }
    ]
  },
  {
    ean: '7891149103300',
    name: 'Cerveja Heineken Long Neck 330ml',
    category: 'Bebidas',
    unit: 'un',
    history: [
      { store: 'Assaí Atacadista', price: 5.49, date: '2026-11-01' },
      { store: 'Atacadão', price: 5.69, date: '2026-11-10' },
      { store: 'Carrefour', price: 6.29, date: '2026-11-18' }
    ]
  },
  {
    ean: '7891000053508',
    name: 'Achocolatado Nescau 370g',
    category: 'Matinais',
    unit: 'un',
    history: [
      { store: 'Atacadão', price: 8.49, date: '2026-10-25' },
      { store: 'Carrefour', price: 9.79, date: '2026-11-12' }
    ]
  },
  {
    ean: '7896045506101',
    name: 'Pão de Forma Tradicional Wickbold 450g',
    category: 'Padaria',
    unit: 'pct',
    history: [
      { store: 'Assaí Atacadista', price: 7.49, date: '2026-11-03' },
      { store: 'Pão de Açúcar', price: 8.99, date: '2026-11-19' }
    ]
  }
];

export const INITIAL_INVOICES = [
  {
    id: 'NFCE-883920',
    store: 'Atacadão - Guarulhos',
    date: '2026-11-04',
    total: 98.44,
    savedAmount: 14.20,
    items: [
      { name: 'Café Torrado e Moído Pilão 500g', qty: 2, price: 16.90 },
      { name: 'Arroz Branco Tipo 1 Camil 5kg', qty: 1, price: 26.50 },
      { name: 'Azeite Extra Virgem Gallo 500ml', qty: 1, price: 38.14 }
    ]
  },
  {
    id: 'NFCE-774102',
    store: 'Carrefour Hipermercado',
    date: '2026-11-12',
    total: 67.85,
    savedAmount: 3.10,
    items: [
      { name: 'Leite Integral Italac 1L', qty: 6, price: 4.99 },
      { name: 'Azeite Extra Virgem Gallo 500ml', qty: 1, price: 37.91 }
    ]
  }
];

export const INITIAL_NOTES = [
  {
    id: 'note-1',
    title: 'Café da Manhã & Semana',
    rawText: 'Comprar café pilão, 4 caixas de leite integral, pão de forma e achocolatado nescau.',
    updatedAt: 'Hoje, 09:30',
    items: [
      { id: 'i1', name: 'Café Torrado e Moído Pilão 500g', qty: 1, estPrice: 16.90, checked: true },
      { id: 'i2', name: 'Leite Integral Italac 1L', qty: 4, estPrice: 4.39, checked: false },
      { id: 'i3', name: 'Pão de Forma Tradicional Wickbold 450g', qty: 1, estPrice: 7.49, checked: false },
      { id: 'i4', name: 'Achocolatado Nescau 370g', qty: 1, estPrice: 8.49, checked: false }
    ]
  }
];

// Presets para simulação imediata no Scanner
export const BARCODE_SIMULATIONS = [
  { label: 'Café Pilão 500g', ean: '7896005800027', currentPrice: 16.49, store: 'Assaí Atacadista' },
  { label: 'Azeite Gallo 500ml', ean: '5601037000112', currentPrice: 45.90, store: 'Pão de Açúcar' },
  { label: 'Leite Italac 1L', ean: '7891000100103', currentPrice: 4.65, store: 'Carrefour' },
  { label: 'Arroz Camil 5kg', ean: '7896006711117', currentPrice: 25.50, store: 'Atacadão' }
];

export const NFCE_SIMULATION = {
  id: 'NFCE-992841',
  store: 'Assaí Atacadista - Dutra',
  date: new Date().toISOString().split('T')[0],
  items: [
    { ean: '7896005800027', name: 'Café Torrado e Moído Pilão 500g', qty: 2, price: 16.29 },
    { ean: '7891000100103', name: 'Leite Integral Italac 1L', qty: 12, price: 4.29 },
    { ean: '7896006744115', name: 'Feijão Carioca Camil 1kg', qty: 2, price: 6.79 },
    { ean: '7891149103300', name: 'Cerveja Heineken Long Neck 330ml', qty: 6, price: 5.39 }
  ]
};
