import React, { useState, useEffect, useMemo, useCallback, useRef, lazy, Suspense } from 'react';
import {
  ScanBarcode, QrCode, ShoppingCart, FileText, History, Sparkles,
  TrendingDown, TrendingUp, CheckCircle2, AlertTriangle, Plus, Minus,
  Trash2, Search, Store, Receipt, Check, X, ArrowRight, ChevronDown,
  ChevronUp, Info, Barcode, Zap, Tag, LocateFixed
} from 'lucide-react';
import {
  INITIAL_PRODUCTS_DB
} from './data/mockData.js';
import { analyzeProductPrice } from './domain/pricing.js';
import { formatBRL } from './utils/formatCurrency.js';
import { api } from './services/api.js';

const BarcodeCamera = lazy(() => import('./components/BarcodeCamera.jsx'));

function getCurrentCoordinates() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ latitude: coords.latitude, longitude: coords.longitude }),
      () => resolve(null),
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 }
    );
  });
}

export default function App() {
  const storeDialogRef = useRef(null);
  const [user, setUser] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [authMode, setAuthMode] = useState('login');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [privacyConsent, setPrivacyConsent] = useState(false);
  const [isPrivacyModalOpen, setIsPrivacyModalOpen] = useState(false);
  const [authError, setAuthError] = useState('');
  const [isSubmittingAuth, setIsSubmittingAuth] = useState(false);

  // Navegação principal
  const [activeTab, setActiveTab] = useState('scanner'); // 'scanner' | 'cart' | 'notes' | 'history'

  // Base de dados local
  const [productsDB, setProductsDB] = useState(INITIAL_PRODUCTS_DB);
  const [invoices, setInvoices] = useState([]);
  const [notes, setNotes] = useState([]);

  // Estado do Carrinho Atual
  const [currentStore, setCurrentStore] = useState('');
  const [storeLocation, setStoreLocation] = useState(null);
  const [nearbyStores, setNearbyStores] = useState([]);
  const [isStorePickerOpen, setIsStorePickerOpen] = useState(false);
  const [isLocatingStore, setIsLocatingStore] = useState(false);
  const [newStoreName, setNewStoreName] = useState('');
  const [cart, setCart] = useState([]);

  // Estado do Scanner & Análise
  const [scanMode, setScanMode] = useState('barcode'); // 'barcode' | 'qrcode'
  const [searchInput, setSearchInput] = useState('');
  const [customPriceInput, setCustomPriceInput] = useState('');
  const [selectedProduct, setSelectedProduct] = useState(null);
  const [scannedPrice, setScannedPrice] = useState(0);
  const [nfcePreview, setNfcePreview] = useState(null);
  const [isParsingNfcePdf, setIsParsingNfcePdf] = useState(false);
  const [qrCodeResult, setQrCodeResult] = useState(null);
  const [barcodeCameraOpen, setBarcodeCameraOpen] = useState(false);
  const [barcodeCameraError, setBarcodeCameraError] = useState('');
  const [awaitingShelfPrice, setAwaitingShelfPrice] = useState(false);
  const [newScannedProductName, setNewScannedProductName] = useState('');
  const [isReadingPriceTag, setIsReadingPriceTag] = useState(false);
  const [priceTagText, setPriceTagText] = useState('');
  const [priceCandidates, setPriceCandidates] = useState([]);
  const [priceTagError, setPriceTagError] = useState('');
  const [isSavingScan, setIsSavingScan] = useState(false);
  const [nearbyResults, setNearbyResults] = useState(null);
  const [nearbyRadius, setNearbyRadius] = useState(5000);
  const [isComparingNearby, setIsComparingNearby] = useState(false);
  const [nearbyError, setNearbyError] = useState('');

  // Estado do Modo Caixa (Checkout)
  const [checkoutMode, setCheckoutMode] = useState(false);

  // Estado do Bloco de Notas IA
  const [activeNoteId, setActiveNoteId] = useState('');
  const [newNoteTitle, setNewNoteTitle] = useState('');
  const [newListItemName, setNewListItemName] = useState('');
  const [noteTextInput, setNoteTextInput] = useState('');
  const [isExtractingAI, setIsExtractingAI] = useState(false);

  // Estado do Histórico (Accordion)
  const [expandedInvoiceId, setExpandedInvoiceId] = useState('');

  // Toast Notification
  const [toast, setToast] = useState(null);

  const showToast = (message, type = 'success') => {
    setToast({ message, type });
    setTimeout(() => {
      setToast(null);
    }, 3200);
  };

  useEffect(() => {
    if (!isStorePickerOpen) return undefined;
    const dialog = storeDialogRef.current;
    const focusableSelector = 'button:not([disabled]), input:not([disabled])';
    const focusable = () => Array.from(dialog?.querySelectorAll(focusableSelector) || []);
    focusable()[0]?.focus();

    const keepFocusInDialog = (event) => {
      if (event.key === 'Escape') {
        setIsStorePickerOpen(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const elements = focusable();
      if (!elements.length) return;
      const first = elements[0];
      const last = elements[elements.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', keepFocusInDialog);
    return () => document.removeEventListener('keydown', keepFocusInDialog);
  }, [isStorePickerOpen]);

  const loadUserData = async (authenticatedUser) => {
    const data = await api.get('/api/bootstrap');
    setUser(authenticatedUser);
    setProductsDB(data.products);
    setInvoices(data.invoices);
    setNotes(data.lists);
    setActiveNoteId(data.lists[0]?.id || '');
    setCart([]);
    setCheckoutMode(false);
    setSelectedProduct(null);
    setScannedPrice(0);
    setCustomPriceInput('');
    setExpandedInvoiceId('');
  };

  useEffect(() => {
    let mounted = true;
    api.get('/api/auth/me')
      .then(({ user: authenticatedUser }) => loadUserData(authenticatedUser))
      .catch((error) => {
        if (error.status !== 401 && mounted) setAuthError(error.message);
      })
      .finally(() => { if (mounted) setAuthReady(true); });
    return () => { mounted = false; };
  }, []);

  const handleAuthSubmit = async (event) => {
    event.preventDefault();
    if (authMode === 'register' && !privacyConsent) {
      setAuthError('Você deve aceitar a Política de Privacidade e os Termos LGPD para criar uma conta.');
      return;
    }
    setAuthError('');
    setIsSubmittingAuth(true);
    try {
      const endpoint = authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const { user: authenticatedUser } = await api.post(endpoint, {
        email: authEmail,
        password: authPassword,
        privacyConsent: authMode === 'register' ? privacyConsent : true
      });
      await loadUserData(authenticatedUser);
      setAuthPassword('');
      setPrivacyConsent(false);
    } catch (error) {
      setAuthError(error.message);
    } finally {
      setIsSubmittingAuth(false);
    }
  };

  const handleLogout = async () => {
    await api.post('/api/auth/logout', {});
    setUser(null);
    setNotes([]);
    setInvoices([]);
    setCart([]);
  };

  const handleClearCart = () => {
    if (!cart.length) return;
    if (!window.confirm('Deseja esvaziar o carrinho atual?')) return;
    setCart([]);
    setCheckoutMode(false);
    showToast('Carrinho esvaziado.');
  };

  const handleClearAccountRecords = async () => {
    const confirmed = window.confirm('Apagar todas as suas listas, notas fiscais e preços enviados? Esta ação não pode ser desfeita. Sua conta, o catálogo compartilhado e os registros de outros usuários serão preservados.');
    if (!confirmed) return;
    try {
      await api.delete('/api/account/records');
      const data = await api.get('/api/bootstrap');
      setProductsDB(data.products);
      setInvoices(data.invoices);
      setNotes(data.lists);
      setActiveNoteId('');
      setSelectedProduct(null);
      setScannedPrice(0);
      setCustomPriceInput('');
      setNearbyResults(null);
      setExpandedInvoiceId('');
      showToast('Seus registros foram apagados.');
    } catch (error) {
      showToast(error.message, 'error');
    }
  };

  // Cálculos do Carrinho
  const cartSummary = useMemo(() => {
    const total = cart.reduce((sum, item) => sum + item.price * item.qty, 0);
    const totalItems = cart.reduce((sum, item) => sum + item.qty, 0);
    const estimatedSavings = cart.reduce((sum, item) => {
      const diff = (item.avgPrice || item.price) - item.price;
      return sum + (diff > 0 ? diff * item.qty : 0);
    }, 0);
    return { total, totalItems, estimatedSavings };
  }, [cart]);

  // Análise de IA para o produto selecionado no Scanner
  const currentAnalysis = useMemo(() => {
    if (!selectedProduct || scannedPrice <= 0) return null;
    return analyzeProductPrice(selectedProduct, scannedPrice);
  }, [selectedProduct, scannedPrice]);

  // ==========================================================================
  // AÇÕES DO SCANNER
  // ==========================================================================

  const handleBarcodeDetected = useCallback((ean) => {
    const normalizedEan = String(ean).trim();
    if (!/^\d{8,14}$/.test(normalizedEan)) {
      setBarcodeCameraOpen(false);
      showToast('O código lido não parece um EAN de produto.', 'error');
      return;
    }
    const product = productsDB.find((entry) => entry.ean === normalizedEan);
    setBarcodeCameraOpen(false);
    setBarcodeCameraError('');
    setNfcePreview(null);
    setSearchInput(normalizedEan);
    setSelectedProduct(product || {
      ean: normalizedEan,
      name: `Produto ${normalizedEan}`,
      category: 'Novo produto',
      unit: 'un',
      history: []
    });
    setNewScannedProductName(product ? product.name : '');
    setScannedPrice(0);
    setCustomPriceInput('');
    setAwaitingShelfPrice(true);
    setPriceCandidates([]);
    setPriceTagText('');
    showToast(product ? `Produto reconhecido: ${product.name}` : 'Código lido. Informe o nome deste produto.', product ? 'success' : 'info');
  }, [productsDB]);

  const handleQRCodeDetected = useCallback((value) => {
    const rawValue = String(value || '').trim();
    setBarcodeCameraOpen(false);
    setBarcodeCameraError('');
    setNfcePreview(null);

    let consultationUrl = null;
    try {
      const parsedUrl = new URL(rawValue);
      if (parsedUrl.protocol === 'https:' || parsedUrl.protocol === 'http:') {
        consultationUrl = parsedUrl.toString();
      }
    } catch {
      // Alguns QR codes podem conter apenas a chave de acesso.
    }

    const accessKey = rawValue.match(/(?:\d[ .-]?){44}/)?.[0].replace(/\D/g, '') || null;
    if (!consultationUrl && !accessKey) {
      setQrCodeResult(null);
      setBarcodeCameraError('O QR foi lido, mas não contém uma URL ou chave de acesso reconhecível de NFC-e.');
      showToast('QR Code lido, mas não parece ser uma NFC-e.', 'error');
      return;
    }

    setQrCodeResult({ rawValue, accessKey, consultationUrl, readAt: new Date().toISOString() });
    showToast('QR Code real lido com sucesso.', 'success');
  }, []);

  const handleNfcePdfSelected = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      showToast('Selecione um arquivo PDF da consulta NFC-e.', 'error');
      return;
    }
    if (file.size > 1_400_000) {
      showToast('O PDF deve ter no máximo 1,4 MB.', 'error');
      return;
    }

    setNfcePreview(null);
    setIsParsingNfcePdf(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = '';
      const chunkSize = 0x8000;
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
      }
      const { preview } = await api.post('/api/scans/nfce/pdf', { pdfBase64: window.btoa(binary) });
      if (qrCodeResult?.accessKey && qrCodeResult.accessKey !== preview.id) {
        showToast('A chave do PDF não corresponde ao QR Code lido.', 'error');
        return;
      }
      setNfcePreview(preview);
      showToast(`${preview.items.length} itens extraídos do PDF. Confira antes de salvar.`, 'success');
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      setIsParsingNfcePdf(false);
    }
  };

  const handlePriceTagPhoto = async (event) => {
    const image = event.target.files?.[0];
    event.target.value = '';
    if (!image) return;

    setIsReadingPriceTag(true);
    setPriceTagError('');
    setPriceCandidates([]);
    setScannedPrice(0);
    setCustomPriceInput('');
    try {
      const { recognizePriceTag } = await import('./services/priceTagOcr.js');
      const result = await recognizePriceTag(image);
      setPriceTagText(result.text);
      setPriceCandidates(result.candidates);
      if (result.candidates.length === 1) {
        setScannedPrice(result.candidates[0]);
        setCustomPriceInput(result.candidates[0].toFixed(2));
      }
      if (!result.candidates.length) {
        setPriceTagError('Não encontrei um preço claro. Tente outra foto, mais próxima e nítida.');
      }
    } catch (error) {
      setPriceTagError(`Falha ao ler a etiqueta: ${error.message}`);
    } finally {
      setIsReadingPriceTag(false);
    }
  };

  const handleConfirmScannedPrice = async () => {
    if (!selectedProduct || !newScannedProductName.trim() || scannedPrice <= 0) return;
    if (!currentStore) {
      setIsStorePickerOpen(true);
      showToast('Defina o mercado antes de salvar o preço.', 'error');
      return;
    }

    setIsSavingScan(true);
    try {
      const location = storeLocation || await getCurrentCoordinates();
      const { product } = await api.post('/api/scans/barcode', {
        ean: selectedProduct.ean,
        name: newScannedProductName.trim(),
        category: selectedProduct.category,
        unit: selectedProduct.unit,
        store: currentStore,
        price: scannedPrice,
        location
      });
      setProductsDB((previous) => [product, ...previous.filter((entry) => entry.ean !== product.ean)]);
      setSelectedProduct(product);
      setNewScannedProductName(product.name);
      setAwaitingShelfPrice(false);
      showToast(location
        ? `Preço de ${formatBRL(scannedPrice)} salvo para ${product.name}.`
        : `Preço salvo sem localização da loja.`, location ? 'success' : 'info');
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      setIsSavingScan(false);
    }
  };

  const findNearbyStores = async () => {
    setIsLocatingStore(true);
    try {
      const location = await getCurrentCoordinates();
      if (!location) {
        showToast('Não foi possível obter sua localização. Informe o mercado manualmente.', 'error');
        return;
      }
      setStoreLocation(location);
      const { stores } = await api.post('/api/stores/nearby', { location, radiusMeters: 1000 });
      setNearbyStores(stores);
      if (stores.length === 1 && stores[0].distanceMeters <= 300) {
        setCurrentStore(stores[0].name);
        setIsStorePickerOpen(false);
        showToast(`Mercado identificado: ${stores[0].name}.`, 'success');
      } else {
        setIsStorePickerOpen(true);
        showToast(stores.length ? 'Escolha a filial mais próxima.' : 'Nenhuma filial conhecida neste local. Informe o nome do mercado.', 'info');
      }
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      setIsLocatingStore(false);
    }
  };

  const chooseStore = (storeName) => {
    setCurrentStore(storeName);
    setNewStoreName('');
    setIsStorePickerOpen(false);
    showToast(`Mercado selecionado: ${storeName}.`, 'success');
  };

  const saveManualStore = (event) => {
    event.preventDefault();
    const storeName = newStoreName.trim().slice(0, 120);
    if (!storeName) return;
    chooseStore(storeName);
  };

  const handleImportNFCe = async () => {
    if (!nfcePreview) return;

    try {
      const { invoice } = await api.post('/api/scans/nfce', nfcePreview);

    // 1. Atualiza histórico de preços na base de produtos
    const updatedDB = [...productsDB];
    nfcePreview.items.forEach((nfItem) => {
      if (!nfItem.ean) return;
      const idx = updatedDB.findIndex((p) => p.ean === nfItem.ean);
      if (idx >= 0) {
        updatedDB[idx] = {
          ...updatedDB[idx],
          history: [
            ...updatedDB[idx].history,
            { store: nfcePreview.store, price: nfItem.price, date: nfcePreview.date }
          ]
        };
      }
    });
    setProductsDB(updatedDB);

      setInvoices((previous) => [invoice, ...previous.filter((entry) => entry.id !== invoice.id)]);
    setNfcePreview(null);
      showToast('Nota e itens salvos no seu histórico.', 'success');
    setActiveTab('history');
    } catch (error) {
      showToast(error.message, 'error');
    }
  };

  const handleManualSearch = (e) => {
    e.preventDefault();
    if (!searchInput.trim()) return;
    setBarcodeCameraOpen(false);

    const query = searchInput.toLowerCase().trim();
    const found = productsDB.find(
      (p) => p.ean.includes(query) || p.name.toLowerCase().includes(query)
    );

    const parsedPrice = parseFloat(customPriceInput.replace(',', '.')) || 12.90;

    if (found) {
      setAwaitingShelfPrice(false);
      setSelectedProduct(found);
      setNewScannedProductName(found.name);
      const latestPrice = customPriceInput ? parsedPrice : found.history[found.history.length - 1].price;
      setScannedPrice(latestPrice);
      setCustomPriceInput(latestPrice.toFixed(2));
      setNfcePreview(null);
      showToast(`Produto encontrado: ${found.name}`);
    } else {
      // Cria produto novo na hora
      const newProd = {
        ean: /^\d+$/.test(query) ? query : String(Math.floor(7891000000000 + Math.random() * 899999999)),
        name: /^\d+$/.test(query) ? `Produto EAN ${query}` : searchInput.trim(),
        category: 'Geral',
        unit: 'un',
        history: []
      };
      setProductsDB([newProd, ...productsDB]);
      setSelectedProduct(newProd);
      setNewScannedProductName(newProd.name);
      setAwaitingShelfPrice(false);
      setScannedPrice(parsedPrice);
      setCustomPriceInput(parsedPrice.toFixed(2));
      setNfcePreview(null);
      showToast('Novo produto cadastrado para análise!');
    }
  };

  const handleUpdateScannedPrice = (val) => {
    setCustomPriceInput(val);
    const num = parseFloat(val.replace(',', '.'));
    if (!isNaN(num) && num > 0) {
      setScannedPrice(num);
    }
  };

  // ==========================================================================
  // AÇÕES DO CARRINHO & CHECKOUT
  // ==========================================================================

  const addToCart = (product, priceToUse, quantity = 1) => {
    if (!product) return;
    const analysis = analyzeProductPrice(product, priceToUse);

    setCart((prev) => {
      const existingIdx = prev.findIndex((item) => item.ean === product.ean);
      if (existingIdx >= 0) {
        const updated = [...prev];
        updated[existingIdx] = {
          ...updated[existingIdx],
          price: priceToUse,
          qty: updated[existingIdx].qty + quantity
        };
        return updated;
      }
      return [
        ...prev,
        {
          ean: product.ean,
          name: product.name,
          price: priceToUse,
          avgPrice: analysis.avgPrice,
          qty: quantity
        }
      ];
    });

    showToast(`${product.name} adicionado ao carrinho!`);
  };

  const updateCartQty = (ean, delta) => {
    setCart((prev) =>
      prev
        .map((item) => (item.ean === ean ? { ...item, qty: item.qty + delta } : item))
        .filter((item) => item.qty > 0)
    );
  };

  const handleFinishPurchase = async () => {
    if (cart.length === 0) return;
    if (!currentStore) {
      setIsStorePickerOpen(true);
      showToast('Defina o mercado antes de finalizar a compra.', 'error');
      return;
    }

    const today = new Date().toISOString().split('T')[0];
    const newInvoice = {
      id: `NFCE-${Math.floor(100000 + Math.random() * 900000)}`,
      store: currentStore,
      date: today,
      total: cartSummary.total,
      savedAmount: cartSummary.estimatedSavings,
      items: cart.map((c) => ({ name: c.name, qty: c.qty, price: c.price }))
    };

    try {
      await api.post('/api/receipts/checkout', {
        ...newInvoice,
        location: storeLocation || await getCurrentCoordinates(),
        items: cart.map((item) => ({ ...item, qty: item.qty }))
      });
      const data = await api.get('/api/bootstrap');
      setProductsDB(data.products);
      setInvoices(data.invoices);
      setCart([]);
      setCheckoutMode(false);
      setActiveTab('history');
      showToast('Compra salva e preços registrados para comparação.', 'success');
    } catch (error) {
      showToast(error.message, 'error');
    }
  };

  // ==========================================================================
  // AÇÕES DO BLOCO DE NOTAS COM IA
  // ==========================================================================

  const activeNote = useMemo(
    () => notes.find((n) => n.id === activeNoteId) || notes[0],
    [notes, activeNoteId]
  );

  useEffect(() => {
    if (activeNote) {
      setNoteTextInput(activeNote.rawText);
    }
    setNearbyResults(null);
    setNearbyError('');
  }, [activeNoteId]);

  const handleCompareNearby = async () => {
    if (!activeNote || activeNote.items.length === 0) return;
    setIsComparingNearby(true);
    setNearbyError('');
    setNearbyResults(null);
    try {
      const location = await getCurrentCoordinates();
      if (!location) {
        setNearbyError('Ative a localização do navegador para procurar preços perto de você.');
        return;
      }
      const result = await api.post('/api/nearby-prices', {
        listId: activeNote.id,
        location,
        radiusMeters: nearbyRadius
      });
      setNearbyResults(result);
    } catch (error) {
      setNearbyError(error.message);
    } finally {
      setIsComparingNearby(false);
    }
  };

  const handleCreateNote = async () => {
    const title = newNoteTitle.trim() || `Lista #${notes.length + 1}`;
    try {
      const { list } = await api.post('/api/lists', { title });
      setNotes((previous) => [list, ...previous]);
      setActiveNoteId(list.id);
      setNewNoteTitle('');
      setNewListItemName('');
      setNoteTextInput('');
      showToast(`Lista "${title}" criada!`);
    } catch (error) {
      showToast(error.message, 'error');
    }
  };

  const handleAddNoteItem = async () => {
    const name = newListItemName.trim();
    if (!name || !activeNote) return;

    const normalizedName = name.toLocaleLowerCase('pt-BR');
    const matchedProduct = productsDB.find(
      (product) => product.name.toLocaleLowerCase('pt-BR') === normalizedName
    ) || productsDB.find((product) =>
      product.name.toLocaleLowerCase('pt-BR').includes(normalizedName)
    );
    const historyPrices = matchedProduct?.history?.map((entry) => entry.price) || [];
    const estimatedPrice = historyPrices.length ? Math.min(...historyPrices) : 9.90;
    try {
      const { item } = await api.post(`/api/lists/${activeNote.id}/items`, {
        name: matchedProduct?.name || name,
        ean: matchedProduct?.ean,
        qty: 1,
        estPrice: estimatedPrice
      });
      setNotes((prev) => prev.map((note) => note.id === activeNote.id
        ? { ...note, items: [...note.items, item], updatedAt: 'Agora mesmo' }
        : note
      ));
      setNewListItemName('');
      showToast(`"${item.name}" adicionado à lista.`);
    } catch (error) {
      showToast(error.message, 'error');
    }
  };

  const handleExtractItemsWithAI = () => {
    if (!noteTextInput.trim() || !activeNote) return;

    setIsExtractingAI(true);
    setTimeout(async () => {
      const text = noteTextInput.toLowerCase();

      // Regras inteligentes + matching com base de dados
      const extracted = [];
      const addMatched = (name, qty, defaultEst) => {
        const dbMatch = productsDB.find((p) => p.name.toLowerCase().includes(name.toLowerCase().split(' ')[0]));
        const minHist = dbMatch && dbMatch.history.length > 0
          ? Math.min(...dbMatch.history.map((h) => h.price))
          : defaultEst;
        extracted.push({
          id: `ext-${Date.now()}-${Math.random()}`,
          name: dbMatch ? dbMatch.name : name,
          ean: dbMatch?.ean,
          qty,
          estPrice: minHist,
          checked: false
        });
      };

      // Reconhecimento semântico de receitas e termos comuns
      if (text.includes('bolo de cenoura')) {
        addMatched('Cenoura Fresca 500g', 1, 3.99);
        addMatched('Farinha de Trigo 1kg', 1, 5.49);
        addMatched('Ovos Brancos 12 un', 1, 9.90);
        addMatched('Óleo de Soja 900ml', 1, 6.79);
        addMatched('Achocolatado Nescau 370g', 1, 8.49);
      }
      if (text.includes('churrasco')) {
        addMatched('Contra Filé Bovino 1kg', 2, 42.90);
        addMatched('Linguiça Toscana 1kg', 1, 19.90);
        addMatched('Carvão Vegetal 3kg', 1, 14.50);
        addMatched('Cerveja Heineken Long Neck 330ml', 12, 5.49);
      }
      if (text.includes('café') || text.includes('cafe')) {
        addMatched('Café Torrado e Moído Pilão 500g', 1, 16.90);
      }
      if (text.includes('leite')) {
        const qtyMatch = text.match(/(\d+)\s*(caixas?\s*de\s*)?leite/);
        addMatched('Leite Integral Italac 1L', qtyMatch ? parseInt(qtyMatch[1], 10) : 2, 4.39);
      }
      if (text.includes('arroz')) {
        addMatched('Arroz Branco Tipo 1 Camil 5kg', 1, 25.90);
      }
      if (text.includes('feijão') || text.includes('feijao')) {
        addMatched('Feijão Carioca Camil 1kg', 1, 6.89);
      }
      if (text.includes('azeite')) {
        addMatched('Azeite Extra Virgem Gallo 500ml', 1, 38.90);
      }
      if (text.includes('pão') || text.includes('pao')) {
        addMatched('Pão de Forma Tradicional Wickbold 450g', 1, 7.49);
      }
      if (text.includes('nescau') || text.includes('achocolatado')) {
        if (!extracted.some((e) => e.name.includes('Nescau'))) {
          addMatched('Achocolatado Nescau 370g', 1, 8.49);
        }
      }

      try {
        const aiResult = await api.post('/api/ai/parse-prompt', { prompt: text });
        if (Array.isArray(aiResult?.items) && aiResult.items.length > 0) {
          for (const item of aiResult.items) {
            addMatched(item.name, item.qty ?? 1, item.estPrice ?? 10);
          }
        }
      } catch {
        // Falha na API ou sem chave Gemini: usa fallback local abaixo
      }

      if (extracted.length === 0) {
        const parts = noteTextInput
          .split(/,|\n| e /)
          .map((s) => s.trim())
          .filter((s) => s.length > 2);
        parts.forEach((part) => {
          const formattedName = part.charAt(0).toUpperCase() + part.slice(1);
          addMatched(formattedName, 1, 9.90);
        });
      }

      try {
        await api.patch(`/api/lists/${activeNote.id}`, { rawText: noteTextInput });
        const { lists } = await api.post(`/api/lists/${activeNote.id}/items/bulk`, { items: extracted });
        setNotes(lists);
        setIsExtractingAI(false);
        showToast(`Itens salvos na lista (${extracted.length} reconhecidos).`);
      } catch (error) {
        setIsExtractingAI(false);
        showToast(error.message, 'error');
      }
    }, 650);
  };

  const toggleNoteItem = async (itemId) => {
    if (!activeNote) return;
    const item = activeNote.items.find((entry) => entry.id === itemId);
    if (!item) return;
    try {
      const { lists } = await api.patch(`/api/lists/${activeNote.id}/items/${itemId}`, { checked: !item.checked });
      setNotes(lists);
    } catch (error) {
      showToast(error.message, 'error');
    }
  };

  const handleRemoveNoteItem = async (itemId) => {
    if (!activeNote) return;
    try {
      await api.delete(`/api/lists/${activeNote.id}/items/${itemId}`);
      setNotes((prev) => prev.map((note) => note.id === activeNote.id
        ? { ...note, items: note.items.filter((item) => item.id !== itemId), updatedAt: 'Agora mesmo' }
        : note
      ));
      showToast('Produto removido da lista.', 'info');
    } catch (error) {
      showToast(error.message, 'error');
    }
  };

  const handleClearActiveNoteItems = async () => {
    if (!activeNote || activeNote.items.length === 0) return;
    if (!window.confirm(`Limpar todos os produtos da lista "${activeNote.title}"?`)) return;

    try {
      await api.delete(`/api/lists/${activeNote.id}/items`);
      setNotes((prev) => prev.map((note) => note.id === activeNote.id
        ? { ...note, items: [], updatedAt: 'Agora mesmo' }
        : note
      ));
      showToast('Produtos removidos. A lista continua disponível.');
    } catch (error) {
      showToast(error.message, 'error');
    }
  };

  const handleDeleteActiveNote = async () => {
    if (!activeNote) return;
    if (!window.confirm(`Excluir a lista "${activeNote.title}" e todos os seus produtos?`)) return;

    try {
      await api.delete(`/api/lists/${activeNote.id}`);
      const remainingNotes = notes.filter((note) => note.id !== activeNote.id);
      setNotes(remainingNotes);
      setActiveNoteId(remainingNotes[0]?.id || '');
      setNewListItemName('');
      setNoteTextInput(remainingNotes[0]?.rawText || '');
      showToast('Lista excluída.', 'info');
    } catch (error) {
      showToast(error.message, 'error');
    }
  };

  const sendNoteItemToCart = async (item) => {
    const prod = productsDB.find((p) => p.ean === item.ean || p.name === item.name) || {
      ean: item.ean || String(Math.floor(7890000000000 + Math.random() * 999999999)),
      name: item.name,
      history: [{ store: currentStore, price: item.estPrice, date: '2026-11-24' }]
    };

    addToCart(prod, item.estPrice, item.qty);
    try {
      const { lists } = await api.patch(`/api/lists/${activeNote.id}/items/${item.id}`, { checked: true });
      setNotes(lists);
    } catch (error) {
      showToast(error.message, 'error');
    }
  };

  // ==========================================================================
  // RENDERIZAÇÃO
  // ==========================================================================

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-100 flex items-center justify-center text-slate-600">
        Conectando ao SmartCart...
      </div>
    );
  }

  if (!user) {
    return (
      <main className="min-h-screen bg-slate-100 flex items-center justify-center p-4 font-sans text-slate-900">
        <section className="w-full max-w-sm bg-white rounded-3xl p-6 shadow-xl border border-slate-200">
          <div className="flex items-center gap-3 mb-6">
            <div className="w-11 h-11 rounded-2xl bg-emerald-500 flex items-center justify-center">
              <ScanBarcode className="w-6 h-6 text-slate-950" />
            </div>
            <div>
              <h1 className="font-black text-xl">SmartCart <span className="text-emerald-600">IA</span></h1>
              <p className="text-xs text-slate-500">Suas listas e preços em um só lugar</p>
            </div>
          </div>

          <h2 className="font-bold text-lg mb-1">
            {authMode === 'register' ? 'Criar sua conta' : 'Entrar na sua conta'}
          </h2>
          <p className="text-sm text-slate-500 mb-5">
            {authMode === 'register'
              ? 'Salve listas de compras e contribua com comparações de preços.'
              : 'Entre para acessar suas listas e histórico.'}
          </p>

          <form onSubmit={handleAuthSubmit} className="space-y-3">
            <label className="block text-xs font-semibold text-slate-600">
              E-mail
              <input
                type="email"
                autoComplete="email"
                required
                value={authEmail}
                onChange={(event) => setAuthEmail(event.target.value)}
                className="mt-1 w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                placeholder="voce@exemplo.com"
              />
            </label>
            <label className="block text-xs font-semibold text-slate-600">
              Senha
              <input
                type="password"
                autoComplete={authMode === 'register' ? 'new-password' : 'current-password'}
                minLength={authMode === 'register' ? 8 : undefined}
                required
                value={authPassword}
                onChange={(event) => setAuthPassword(event.target.value)}
                className="mt-1 w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                placeholder={authMode === 'register' ? 'Pelo menos 8 caracteres' : 'Sua senha'}
              />
            </label>

            {authMode === 'register' && (
              <div className="flex items-start gap-2 pt-1">
                <input
                  type="checkbox"
                  id="privacyConsent"
                  required
                  checked={privacyConsent}
                  onChange={(e) => setPrivacyConsent(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                />
                <label htmlFor="privacyConsent" className="text-xs text-slate-600 leading-relaxed">
                  Li e concordo com a{' '}
                  <button
                    type="button"
                    onClick={() => setIsPrivacyModalOpen(true)}
                    className="text-emerald-700 font-semibold underline hover:text-emerald-800"
                  >
                    Política de Privacidade e Termos LGPD
                  </button>
                  .
                </label>
              </div>
            )}

            {authError && (
              <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-100 rounded-xl p-3">
                {authError}
              </p>
            )}

            <button
              type="submit"
              disabled={isSubmittingAuth}
              className="w-full bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold py-3 rounded-xl transition"
            >
              {isSubmittingAuth ? 'Aguarde...' : authMode === 'register' ? 'Criar conta' : 'Entrar'}
            </button>
          </form>

          <button
            type="button"
            onClick={() => {
              setAuthError('');
              setAuthMode(authMode === 'register' ? 'login' : 'register');
            }}
            className="w-full mt-4 text-sm font-semibold text-emerald-700 hover:underline"
          >
            {authMode === 'register' ? 'Já tenho uma conta' : 'Criar uma nova conta'}
          </button>
        </section>

        {isPrivacyModalOpen && (
          <div className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
            <div className="bg-white rounded-3xl max-w-lg w-full p-6 shadow-2xl border border-slate-200 space-y-4 max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-lg text-slate-900">Política de Privacidade e LGPD</h3>
                <button
                  type="button"
                  onClick={() => setIsPrivacyModalOpen(false)}
                  className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-700"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="space-y-3 text-sm text-slate-600 leading-relaxed">
                <p>
                  O <strong>SmartCart IA</strong> está comprometido com a proteção da sua privacidade e o rigoroso cumprimento da Lei Geral de Proteção de Dados (LGPD - Lei nº 13.709/2018).
                </p>
                <h4 className="font-semibold text-slate-800 pt-1">1. Dados Coletados e Finalidade</h4>
                <p>
                  Coletamos seu e-mail (para autenticação), listas de compras, recibos/notas fiscais (NFC-e) e, opcionalmente, sua geolocalização ao registrar preços para geolocalizar filiais e permitir comparações precisas em um raio de até 300m.
                </p>
                <h4 className="font-semibold text-slate-800 pt-1">2. Compartilhamento Anônimo de Preços</h4>
                <p>
                  Os preços e produtos observados (via scanner de código de barras, NFC-e ou checkout) alimentam o histórico coletivo de comparação de preços para beneficiar toda a comunidade. <strong>Nenhum dado pessoal ou identificador de usuário</strong> é retornado ou associado publicamente às observações de preços.
                </p>
                <h4 className="font-semibold text-slate-800 pt-1">3. Prazo de Retenção</h4>
                <p>
                  Seus dados são armazenados de forma segura enquanto sua conta estiver ativa. Você tem o direito de solicitar a exclusão permanente de todos os seus registros a qualquer momento através da opção "Apagar meus registros" nas configurações da conta ou encerrando seu cadastro.
                </p>
                <h4 className="font-semibold text-slate-800 pt-1">4. Canal de Exclusão e Suporte</h4>
                <p>
                  Para exercer seus direitos de acesso, retificação ou exclusão de dados conforme a LGPD, entre em contato através do e-mail de suporte <a href="mailto:tecnoactivaware@gmail.com" className="text-emerald-700 font-semibold underline">tecnoactivaware@gmail.com</a> ou escaneie o QR Code de suporte abaixo:
                </p>
                <div className="flex flex-col items-center justify-center pt-2 pb-1">
                  <img src="/qrcode_support.png" alt="QR Code de Suporte" className="w-32 h-32 object-contain rounded-xl border border-slate-200 bg-white p-1 shadow-sm" />
                  <span className="text-xs font-medium text-slate-600 mt-1.5 font-mono">tecnoactivaware@gmail.com</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsPrivacyModalOpen(false)}
                className="w-full bg-slate-900 hover:bg-slate-800 text-white font-bold py-3 rounded-xl transition"
              >
                Entendido
              </button>
            </div>
          </div>
        )}
      </main>
    );
  }

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900 flex justify-center font-sans">
      <a className="skip-link" href="#main-content">Pular para o conteúdo principal</a>
      {/* Container Mobile-First Elegante */}
      <div className="w-full max-w-md sm:max-w-3xl lg:max-w-5xl xl:max-w-6xl bg-slate-50 min-h-screen shadow-2xl flex flex-col relative border-x border-slate-200">

        {/* TOAST NOTIFICATION */}
        {toast && (
          <div role={toast.type === 'error' ? 'alert' : 'status'} aria-live={toast.type === 'error' ? 'assertive' : 'polite'} className="fixed top-4 left-1/2 -translate-x-1/2 z-50 w-[90%] max-w-sm animate-bounce">
            <div
              className={`px-4 py-3 rounded-2xl shadow-lg flex items-center gap-3 text-sm font-medium border ${
                toast.type === 'success'
                  ? 'bg-emerald-600 text-white border-emerald-500'
                  : 'bg-slate-900 text-white border-slate-700'
              }`}
            >
              <Sparkles className="w-4 h-4 shrink-0 text-emerald-300" />
              <span>{toast.message}</span>
            </div>
          </div>
        )}

        {/* HEADER SUPERIOR */}
        <header className="bg-slate-900 text-white px-4 sm:px-6 lg:px-8 pt-4 pb-3 sticky top-0 z-30 shadow-md">
          <div className="flex flex-wrap items-center justify-between gap-y-2">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-emerald-500 flex items-center justify-center shadow-inner">
                <ScanBarcode className="w-5 h-5 text-slate-950 stroke-[2.5]" />
              </div>
              <div>
                <div className="flex items-center gap-1.5">
                  <h1 className="font-bold text-base tracking-tight">SmartCart</h1>
                  <span className="text-[10px] font-extrabold uppercase px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
                    IA
                  </span>
                </div>
                <p className="app-tagline text-[11px] text-slate-400">Notas & Comparador Inteligente</p>
              </div>
            </div>

            {/* Seletor de Mercado Atual */}
            <div className="flex items-center gap-2 ml-auto">
              <button
                type="button"
                onClick={() => setIsStorePickerOpen(true)}
                aria-label="Selecionar mercado atual"
                aria-haspopup="dialog"
                aria-expanded={isStorePickerOpen}
                className="flex items-center gap-1.5 bg-slate-800 px-2.5 py-1.5 rounded-xl border border-slate-700 hover:bg-slate-700 transition max-w-[145px]"
              >
                <Store className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span className="text-xs font-medium text-slate-100 truncate">{currentStore || 'Definir mercado'}</span>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              </button>
              <button
                type="button"
                onClick={handleLogout}
                title={`Sair de ${user.email}`}
                className="text-[11px] font-semibold text-slate-300 hover:text-white"
              >
                Sair
              </button>
            </div>
          </div>
        </header>

        {isStorePickerOpen && (
          <div className="fixed inset-0 z-40 bg-slate-950/55 flex items-end sm:items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="store-picker-title">
            <section ref={storeDialogRef} className="w-full max-w-md sm:max-w-xl rounded-3xl bg-white p-5 sm:p-6 shadow-2xl space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 id="store-picker-title" className="font-bold text-slate-900">Onde você está comprando?</h2>
                  <p className="mt-1 text-xs text-slate-500">Use a localização para sugerir filiais já registradas ou informe um novo mercado.</p>
                </div>
                <button type="button" onClick={() => setIsStorePickerOpen(false)} className="p-1 text-slate-400 hover:text-slate-700" aria-label="Fechar seletor de mercado">
                  <X className="w-5 h-5" />
                </button>
              </div>

              <button
                type="button"
                onClick={findNearbyStores}
                disabled={isLocatingStore}
                className="w-full rounded-xl bg-emerald-600 px-4 py-3 text-sm font-bold text-white hover:bg-emerald-500 disabled:opacity-60 transition"
              >
                <LocateFixed className="inline w-4 h-4 mr-1.5" />
                {isLocatingStore ? 'Localizando...' : 'Usar minha localização'}
              </button>

              {nearbyStores.length > 0 && (
                <div className="space-y-2">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-slate-400">Filiais próximas</p>
                  {nearbyStores.map((store) => (
                    <button
                      key={store.id}
                      type="button"
                      onClick={() => chooseStore(store.name)}
                      className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-left hover:border-emerald-400 hover:bg-emerald-50 transition"
                    >
                      <span className="block text-sm font-semibold text-slate-900">{store.name}</span>
                      <span className="text-xs text-slate-500">{store.distanceMeters < 1000 ? `${store.distanceMeters} m de distância` : `${(store.distanceMeters / 1000).toFixed(1)} km de distância`}</span>
                    </button>
                  ))}
                </div>
              )}

              <form onSubmit={saveManualStore} className="border-t border-slate-100 pt-4 space-y-2">
                <label className="block text-xs font-semibold text-slate-700" htmlFor="new-store-name">Nome do mercado</label>
                <div className="flex gap-2">
                  <input
                    id="new-store-name"
                    value={newStoreName}
                    onChange={(event) => setNewStoreName(event.target.value)}
                    maxLength={120}
                    placeholder="Ex.: Mercado do Bairro"
                    className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                  <button type="submit" className="rounded-xl bg-slate-900 px-3 text-sm font-bold text-white hover:bg-slate-700">Usar</button>
                </div>
                <p className="text-[11px] text-slate-500">A filial será vinculada a esta localização quando você salvar um preço ou uma compra.</p>
              </form>
            </section>
          </div>
        )}

        {/* CONTEÚDO PRINCIPAL */}
        <main id="main-content" tabIndex="-1" className="flex-1 overflow-y-auto pb-24 md:pb-28 px-4 sm:px-6 lg:px-8 pt-4 sm:pt-6 space-y-4">

          {/* ================================================================ */}
          {/* ABA 1: SCANNER INTELIGENTE & ANÁLISE DE PREÇOS                   */}
          {/* ================================================================ */}
          {activeTab === 'scanner' && (
            <div className="scanner-layout space-y-4 lg:grid lg:grid-cols-2 lg:gap-6 lg:space-y-0">
              {/* Seletor Modo Scanner: Código de Barras vs QR Code NFC-e */}
              <div className="grid grid-cols-2 gap-2 bg-slate-200/80 p-1 rounded-2xl lg:col-span-2" role="group" aria-label="Modo de leitura">
                <button
                  type="button"
                  onClick={() => {
                    setScanMode('barcode');
                    setNfcePreview(null);
                  }}
                  className={`py-2 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-all ${
                    scanMode === 'barcode'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                  aria-pressed={scanMode === 'barcode'}
                >
                  <ScanBarcode className="w-4 h-4 text-emerald-600" />
                  Produto (EAN)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBarcodeCameraOpen(false);
                    setScanMode('qrcode');
                  }}
                  className={`py-2 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-all ${
                    scanMode === 'qrcode'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                  aria-pressed={scanMode === 'qrcode'}
                >
                  <QrCode className="w-4 h-4 text-emerald-600" />
                  Nota Fiscal (QR)
                </button>
              </div>

              {/* Leitor de código */}
              <div className="relative bg-slate-900 rounded-3xl p-4 sm:p-5 text-white overflow-hidden shadow-lg border border-slate-800">
                <div className="flex items-center justify-between text-[11px] text-slate-400 mb-2">
                  <span className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" aria-hidden="true" />
                    {scanMode === 'barcode' ? 'Leitor de código de barras' : 'Leitor NFC-e'}
                  </span>
                  <span>{scanMode === 'barcode' ? 'Aponte para o código de barras' : 'Aponte para o QR Code da NFC-e'}</span>
                </div>

                <div className="space-y-2 mb-3">
                    <button
                      type="button"
                      onClick={() => {
                        setBarcodeCameraError('');
                        setQrCodeResult(null);
                        setBarcodeCameraOpen(true);
                      }}
                      className="w-full bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs px-4 py-2.5 rounded-xl transition"
                    >
                      {scanMode === 'barcode'
                        ? <ScanBarcode className="w-4 h-4 inline mr-1.5" />
                        : <QrCode className="w-4 h-4 inline mr-1.5" />}
                      {scanMode === 'barcode' ? 'Abrir câmera e ler EAN' : 'Abrir câmera e ler QR da NFC-e'}
                    </button>
                    {barcodeCameraError && (
                      <p role="alert" className="text-xs text-amber-300">{barcodeCameraError}</p>
                    )}
                    {barcodeCameraOpen && (
                      <div className="space-y-2">
                        <Suspense fallback={<p className="text-xs text-slate-300 py-4 text-center">Carregando leitor...</p>}>
                          <BarcodeCamera
                            onDetected={scanMode === 'barcode' ? handleBarcodeDetected : handleQRCodeDetected}
                            onError={setBarcodeCameraError}
                            scanMode={scanMode}
                          />
                        </Suspense>
                        <button
                          type="button"
                          onClick={() => setBarcodeCameraOpen(false)}
                          className="w-full text-xs font-semibold text-slate-300 py-1.5 hover:text-white"
                        >
                          Fechar câmera
                        </button>
                      </div>
                    )}
                </div>

                {/* Área do Retículo de Leitura */}
                <div className="relative h-36 rounded-2xl bg-slate-950/90 border border-slate-700/80 flex flex-col items-center justify-center overflow-hidden" aria-hidden="true">
                  {/* Cantos do Scanner */}
                  <div className="absolute top-3 left-3 w-5 h-5 border-t-2 border-l-2 border-emerald-400 rounded-tl-md" />
                  <div className="absolute top-3 right-3 w-5 h-5 border-t-2 border-r-2 border-emerald-400 rounded-tr-md" />
                  <div className="absolute bottom-3 left-3 w-5 h-5 border-b-2 border-l-2 border-emerald-400 rounded-bl-md" />
                  <div className="absolute bottom-3 right-3 w-5 h-5 border-b-2 border-r-2 border-emerald-400 rounded-br-md" />

                  {/* Linha laser animada */}
                  <div
                    className="w-4/5 h-0.5 bg-emerald-400 shadow-[0_0_12px_#10b981] animate-pulse"
                  />

                  {scanMode === 'barcode' ? (
                    <div className="mt-3 text-center">
                      <Barcode className="w-10 h-10 text-slate-500 mx-auto mb-1" />
                      <p className="text-[11px] text-slate-400">
                        Abra a câmera para ler o código de barras do produto
                      </p>
                    </div>
                  ) : (
                    <div className="mt-2 text-center px-4">
                      <QrCode className="w-10 h-10 text-emerald-400/80 mx-auto mb-1.5" />
                      <p className="text-[11px] text-slate-400">Leia o QR Code impresso no comprovante da NFC-e.</p>
                    </div>
                  )}
                </div>

                {scanMode === 'qrcode' && (
                  <label className={`mt-3 block text-center font-bold text-xs px-4 py-2.5 rounded-xl transition ${isParsingNfcePdf ? 'bg-slate-700 text-slate-300' : 'bg-white text-slate-900 hover:bg-emerald-50 cursor-pointer'}`}>
                    {isParsingNfcePdf ? 'Extraindo itens do PDF...' : 'Selecionar PDF da consulta NFC-e'}
                    <input
                      type="file"
                      accept="application/pdf,.pdf"
                      onChange={handleNfcePdfSelected}
                      disabled={isParsingNfcePdf}
                      className="sr-only"
                    />
                  </label>
                )}

              </div>

              {/* Busca Manual por EAN ou Nome */}
              <form onSubmit={handleManualSearch} className="bg-white p-3 sm:p-4 rounded-2xl shadow-sm border border-slate-200/80 space-y-2 self-start">
                <label htmlFor="product-search" className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                  <Search className="w-3.5 h-3.5 text-emerald-600" />
                  Digitar Código EAN ou Nome do Produto
                </label>
                <div className="flex gap-2">
                  <input
                    id="product-search"
                    type="text"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    placeholder="Ex: Azeite, 7896005800027..."
                    aria-describedby="product-search-help"
                    className="flex-1 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                  <button
                    type="submit"
                    className="bg-slate-900 hover:bg-slate-800 text-white px-4 py-2 rounded-xl text-xs font-semibold transition"
                  >
                    Buscar
                  </button>
                </div>
                <p id="product-search-help" className="sr-only">Informe o nome do produto ou seu código EAN e pressione Buscar.</p>
              </form>

              {qrCodeResult && scanMode === 'qrcode' && (
                <div className="bg-white rounded-2xl border border-emerald-200 p-4 space-y-3 shadow-sm">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-[10px] uppercase tracking-wider font-bold text-emerald-700">QR Code lido pela câmera</p>
                      <h3 className="font-bold text-slate-900 text-sm mt-1">Dados da NFC-e</h3>
                    </div>
                    <button
                      type="button"
                      onClick={() => setQrCodeResult(null)}
                      className="p-1.5 text-slate-400 hover:text-slate-700"
                      aria-label="Limpar QR Code lido"
                    ><X className="w-4 h-4" /></button>
                  </div>
                  {qrCodeResult.accessKey && (
                    <div>
                      <p className="text-[10px] text-slate-500 font-semibold">Chave de acesso</p>
                      <p className="font-mono text-xs text-slate-800 break-all">{qrCodeResult.accessKey}</p>
                    </div>
                  )}
                  {qrCodeResult.consultationUrl ? (
                    <a
                      href={qrCodeResult.consultationUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block text-center bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs px-4 py-2.5 rounded-xl"
                    >Abrir consulta indicada no QR</a>
                  ) : (
                    <p className="text-xs text-amber-700 bg-amber-50 rounded-xl p-3">O código contém a chave, mas não um endereço de consulta.</p>
                  )}
                  <details className="text-xs">
                    <summary className="cursor-pointer text-slate-500 font-semibold">Ver conteúdo completo lido</summary>
                    <p className="mt-2 p-2 bg-slate-50 rounded-lg break-all text-slate-600">{qrCodeResult.rawValue}</p>
                  </details>
                  <p className="text-[11px] text-slate-500">A leitura recupera o endereço e a chave. Os itens da nota precisam ser consultados no portal da SEFAZ ou importados por outro meio.</p>
                </div>
              )}

              {/* RESULTADO DA LEITURA DE QR CODE NFC-e */}
              {nfcePreview && (
                <div className="bg-white rounded-3xl p-4 shadow-md border-2 border-emerald-500/40 space-y-3">
                  <div className="flex items-start justify-between">
                    <div>
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                        <Receipt className="w-3 h-3" /> NFC-e Reconhecida
                      </span>
                      <h3 className="font-bold text-slate-900 text-sm mt-1">{nfcePreview.store}</h3>
                      <p className="text-xs text-slate-500">Chave: {nfcePreview.id} • {nfcePreview.date}</p>
                    </div>
                    <button onClick={() => setNfcePreview(null)} className="text-slate-400 hover:text-slate-600 p-1">
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="divide-y divide-slate-100 border-y border-slate-100 py-1">
                    {nfcePreview.items.map((item, idx) => (
                      <div key={idx} className="py-2 flex items-center justify-between text-xs">
                        <div>
                          <p className="font-medium text-slate-800">{item.name}</p>
                          <p className="text-slate-400">{item.qty} {item.unit || 'un'} × {formatBRL(item.price)}{item.code ? ` • cód. ${item.code}` : ''}</p>
                        </div>
                        <span className="font-bold text-slate-900">{formatBRL(item.lineTotal ?? item.qty * item.price)}</span>
                      </div>
                    ))}
                  </div>

                  <div className="flex justify-between text-xs font-bold text-slate-700">
                    <span>Total a pagar</span><span>{formatBRL(nfcePreview.total || nfcePreview.items.reduce((sum, item) => sum + item.qty * item.price, 0))}</span>
                  </div>
                  {nfcePreview.discount > 0 && (
                    <div className="flex justify-between text-xs text-slate-500">
                      <span>Descontos da nota</span><span>{formatBRL(nfcePreview.discount)}</span>
                    </div>
                  )}

                  <button
                    onClick={handleImportNFCe}
                    className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-bold py-3 rounded-2xl text-sm shadow-md flex items-center justify-center gap-2 transition"
                  >
                    <Sparkles className="w-4 h-4" />
                    Salvar nota e itens no histórico
                  </button>
                  <p className="text-[11px] text-slate-500 text-center">Confira os dados antes de salvar. Códigos internos da loja não substituem o EAN para comparação entre mercados.</p>
                </div>
              )}

              {selectedProduct && awaitingShelfPrice && !nfcePreview && (
                <section className="bg-white rounded-3xl p-4 border border-emerald-200 shadow-sm space-y-3">
                  <div>
                    <p className="text-[10px] uppercase tracking-wide font-bold text-emerald-700">EAN reconhecido</p>
                    <p className="font-mono text-xs text-slate-500">{selectedProduct.ean}</p>
                  </div>

                  {!productsDB.some((product) => product.ean === selectedProduct.ean) && (
                    <label className="block text-xs font-semibold text-slate-600">
                      Nome do produto
                      <input
                        type="text"
                        value={newScannedProductName}
                        onChange={(event) => setNewScannedProductName(event.target.value)}
                        className="mt-1 w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                        placeholder="Ex: Café em pó 500g"
                      />
                    </label>
                  )}

                  <label htmlFor="price-tag-photo" className="block text-xs font-semibold text-slate-600">
                    Fotografe a etiqueta da gôndola para ler o preço:
                  </label>
                  <input
                    id="price-tag-photo"
                    type="file"
                    accept="image/*"
                    capture="environment"
                    onChange={handlePriceTagPhoto}
                    disabled={isReadingPriceTag}
                    className="block w-full text-xs text-slate-600 file:mr-3 file:rounded-xl file:border-0 file:bg-slate-900 file:px-3 file:py-2 file:font-bold file:text-white hover:file:bg-slate-800"
                  />

                  {isReadingPriceTag && (
                    <p className="text-xs text-emerald-700 animate-pulse">Lendo texto da etiqueta...</p>
                  )}
                  {priceTagError && <p role="alert" className="text-xs text-red-700">{priceTagError}</p>}

                  {priceCandidates.length > 1 && (
                    <div className="space-y-2">
                      <p className="text-xs font-semibold text-slate-600">Escolha o preço identificado:</p>
                      <div className="flex flex-wrap gap-2">
                        {priceCandidates.map((candidate) => (
                          <button
                            key={candidate}
                            type="button"
                            onClick={() => {
                              setScannedPrice(candidate);
                              setCustomPriceInput(candidate.toFixed(2));
                            }}
                            className={`px-3 py-2 rounded-xl border text-sm font-bold ${
                              scannedPrice === candidate
                                ? 'bg-emerald-600 text-white border-emerald-600'
                                : 'bg-white text-slate-700 border-slate-200'
                            }`}
                          >
                            {formatBRL(candidate)}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {priceTagText && (
                    <details className="text-xs text-slate-500">
                      <summary className="cursor-pointer font-semibold">Ver texto lido</summary>
                      <p className="mt-1 whitespace-pre-wrap">{priceTagText}</p>
                    </details>
                  )}

                  <label className="block text-xs font-semibold text-slate-600">
                    Confirme, ajuste ou digite o preço
                    <div className="mt-1 flex items-center gap-2">
                      <span className="font-bold text-slate-400">R$</span>
                      <input
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={customPriceInput}
                        onChange={(event) => handleUpdateScannedPrice(event.target.value)}
                        className="w-32 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      />
                    </div>
                  </label>

                  <button
                    type="button"
                    onClick={handleConfirmScannedPrice}
                    disabled={isSavingScan || isReadingPriceTag || !newScannedProductName.trim() || scannedPrice <= 0}
                    className="w-full bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-bold py-3 rounded-xl text-sm transition"
                  >
                    {isSavingScan ? 'Salvando leitura...' : 'Confirmar preço e comparar'}
                  </button>
                  <p className="text-[10px] text-slate-400 text-center">
                    O preço só será salvo após confirmação. Se permitir localização, a filial poderá aparecer nas buscas próximas.
                  </p>
                </section>
              )}

              {/* CARD DE ANÁLISE DE PREÇOS POR IA (PRODUTO ESCANEADO) */}
              {selectedProduct && currentAnalysis && !awaitingShelfPrice && !nfcePreview && (
                <div className="bg-white rounded-3xl p-4 shadow-md border border-slate-200 space-y-4">
                  {/* Cabeçalho do Produto */}
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="text-[11px] font-mono text-slate-400">EAN: {selectedProduct.ean}</span>
                      <h2 className="font-bold text-base text-slate-900 leading-snug">{selectedProduct.name}</h2>
                    </div>
                    <span className="text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-slate-100 text-slate-600 shrink-0">
                      {selectedProduct.category}
                    </span>
                  </div>

                  {/* Badge Inteligente da IA */}
                  <div className={`p-3 rounded-2xl border flex items-start gap-2.5 ${currentAnalysis.badgeColor}`}>
                    {currentAnalysis.status === 'expensive' ? (
                      <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5 text-amber-600" />
                    ) : (
                      <TrendingDown className="w-5 h-5 shrink-0 mt-0.5 text-emerald-600" />
                    )}
                    <div>
                      <div className="font-bold text-xs">{currentAnalysis.badgeText}</div>
                      <p className="text-[11px] opacity-90 mt-0.5 leading-relaxed">
                        {currentAnalysis.recommendation}
                      </p>
                    </div>
                  </div>

                  {/* Preço na Gôndola Editável */}
                  <div className="bg-slate-50 p-3 rounded-2xl border border-slate-200/80 flex items-center justify-between">
                    <div>
                      <label className="text-[11px] font-semibold text-slate-500 block">
                        Preço Atual ({currentStore})
                      </label>
                      <span className="text-[10px] text-slate-400">Altere para simular outro valor</span>
                    </div>
                    <div className="flex items-center gap-1 bg-white border border-slate-300 rounded-xl px-3 py-1.5 focus-within:ring-2 focus-within:ring-emerald-500">
                      <span className="text-sm font-bold text-slate-400">R$</span>
                      <input
                        type="number"
                        step="0.01"
                        value={customPriceInput}
                        onChange={(e) => handleUpdateScannedPrice(e.target.value)}
                        className="w-20 text-right font-extrabold text-lg text-slate-900 focus:outline-none"
                      />
                    </div>
                  </div>

                  {/* Gráfico / Barra Comparativa Visual */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-700 flex items-center gap-1">
                        <Sparkles className="w-3.5 h-3.5 text-emerald-600" />
                        Comparativo Histórico IA
                      </span>
                      <span className="text-[11px] text-slate-400">{selectedProduct.history.length} registros</span>
                    </div>

                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div className="bg-emerald-50 border border-emerald-200/70 rounded-xl p-2">
                        <div className="text-[10px] text-emerald-700 font-medium">Menor Histórico</div>
                        <div className="text-sm font-extrabold text-emerald-800 mt-0.5">
                          {formatBRL(currentAnalysis.minPrice)}
                        </div>
                        <div className="text-[9px] text-emerald-600 truncate">{currentAnalysis.bestStore}</div>
                      </div>

                      <div className="bg-slate-50 border border-slate-200 rounded-xl p-2">
                        <div className="text-[10px] text-slate-500 font-medium">Preço Médio</div>
                        <div className="text-sm font-extrabold text-slate-800 mt-0.5">
                          {formatBRL(currentAnalysis.avgPrice)}
                        </div>
                        <div className="text-[9px] text-slate-400">4 mercados</div>
                      </div>

                      <div className="bg-slate-900 text-white rounded-xl p-2">
                        <div className="text-[10px] text-slate-300 font-medium">Preço Atual</div>
                        <div className="text-sm font-extrabold text-emerald-400 mt-0.5">
                          {formatBRL(scannedPrice)}
                        </div>
                        <div className="text-[9px] text-slate-400 truncate">{currentStore}</div>
                      </div>
                    </div>

                    {/* Histórico detalhado por mercado */}
                    {selectedProduct.history.length > 0 && (
                      <div className="pt-1 space-y-1">
                        {selectedProduct.history.slice(-3).map((h, i) => (
                          <div key={i} className="flex items-center justify-between text-[11px] text-slate-500 px-1">
                            <span>{h.store} <span className="text-slate-400">({h.date})</span></span>
                            <span className="font-semibold text-slate-700">{formatBRL(h.price)}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Botão Adicionar ao Carrinho */}
                  <button
                    onClick={() => addToCart(selectedProduct, scannedPrice)}
                    className="w-full bg-emerald-600 hover:bg-emerald-500 active:scale-[0.99] text-white font-bold py-3.5 rounded-2xl shadow-lg shadow-emerald-600/20 flex items-center justify-center gap-2 transition"
                  >
                    <ShoppingCart className="w-5 h-5" />
                    Adicionar ao Carrinho • {formatBRL(scannedPrice)}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* ================================================================ */}
          {/* ABA 2: CARRINHO DE COMPRAS & MODO CAIXA (CHECKOUT)               */}
          {/* ================================================================ */}
          {activeTab === 'cart' && (
            <div className="cart-layout space-y-4 lg:grid lg:grid-cols-2 lg:gap-6 lg:space-y-0">
              {/* Toggle Modo Caixa */}
              <div className="flex flex-wrap items-center justify-between gap-3 bg-white p-3 sm:p-4 rounded-2xl border border-slate-200 shadow-sm lg:col-span-2">
                <div>
                  <h2 className="font-bold text-sm text-slate-900">Carrinho em {currentStore}</h2>
                  <p className="text-xs text-slate-500">{cartSummary.totalItems} itens adicionados</p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={handleClearCart}
                    disabled={cart.length === 0}
                    className="px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 text-rose-700 bg-rose-50 hover:bg-rose-100 disabled:opacity-40 disabled:cursor-not-allowed transition"
                  >
                    <Trash2 className="w-4 h-4" /> Esvaziar
                  </button>
                  <button
                    onClick={() => setCheckoutMode(!checkoutMode)}
                    disabled={cart.length === 0}
                    className={`px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition ${
                      checkoutMode
                        ? 'bg-slate-900 text-white'
                        : 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200 disabled:opacity-40'
                    }`}
                  >
                    <Barcode className="w-4 h-4" />
                    {checkoutMode ? 'Sair Modo Caixa' : 'Modo Caixa'}
                  </button>
                </div>
              </div>

              {cart.length === 0 ? (
                <div className="bg-white rounded-3xl p-8 text-center border border-slate-200 space-y-3 lg:col-span-2">
                  <div className="w-14 h-14 bg-slate-100 rounded-full flex items-center justify-center mx-auto text-slate-400">
                    <ShoppingCart className="w-7 h-7" />
                  </div>
                  <h3 className="font-bold text-slate-800">Seu carrinho está vazio</h3>
                  <p className="text-xs text-slate-500 max-w-xs mx-auto">
                    Escaneie produtos na gôndola ou importe itens das suas notas inteligentes.
                  </p>
                  <button
                    onClick={() => setActiveTab('scanner')}
                    className="bg-emerald-600 text-white text-xs font-bold px-5 py-2.5 rounded-xl inline-flex items-center gap-1.5"
                  >
                    <ScanBarcode className="w-4 h-4" /> Ir para o Scanner
                  </button>
                </div>
              ) : checkoutMode ? (
                /* MODO CAIXA DE ALTO CONTRASTE */
                <div className="bg-slate-950 text-white rounded-3xl p-5 shadow-xl border-2 border-emerald-500 space-y-5 lg:col-span-2">
                  <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                    <div>
                      <span className="text-[10px] uppercase tracking-widest text-emerald-400 font-bold">
                        Modo Conferência de Caixa
                      </span>
                      <h3 className="text-lg font-extrabold">{currentStore}</h3>
                    </div>
                    <div className="text-right">
                      <span className="text-xs text-slate-400">Total a Pagar</span>
                      <div className="text-2xl font-black text-emerald-400">{formatBRL(cartSummary.total)}</div>
                    </div>
                  </div>

                  {/* Código Consolidado Simulado */}
                  <div className="bg-white text-slate-950 rounded-2xl p-4 text-center space-y-2">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                      Passe este código no leitor ou confira na esteira
                    </p>
                    <div className="flex justify-center items-center gap-1 h-14 overflow-hidden px-4">
                      {Array.from({ length: 38 }).map((_, i) => (
                        <div
                          key={i}
                          className="bg-slate-950 h-full"
                          style={{ width: i % 3 === 0 ? '4px' : i % 2 === 0 ? '2px' : '1px' }}
                        />
                      ))}
                    </div>
                    <p className="font-mono text-xs font-bold tracking-widest">
                      SMARTCART-{cartSummary.totalItems}ITENS-{Math.round(cartSummary.total * 100)}
                    </p>
                  </div>

                  {/* Lista de Alto Contraste para Esteira */}
                  <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                    {cart.map((item) => (
                      <div
                        key={item.ean}
                        className="flex items-center justify-between bg-slate-900 p-3 rounded-xl border border-slate-800"
                      >
                        <div className="pr-2">
                          <div className="text-sm font-bold text-white">
                            {item.qty}x {item.name}
                          </div>
                          <div className="text-xs text-slate-400">Unit: {formatBRL(item.price)}</div>
                        </div>
                        <div className="text-base font-extrabold text-emerald-400 shrink-0">
                          {formatBRL(item.qty * item.price)}
                        </div>
                      </div>
                    ))}
                  </div>

                  <button
                    onClick={handleFinishPurchase}
                    className="w-full bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black py-4 rounded-2xl text-sm shadow-lg flex items-center justify-center gap-2 transition"
                  >
                    <CheckCircle2 className="w-5 h-5" />
                    Finalizar Compra e Salvar Nota
                  </button>
                </div>
              ) : (
                /* VISUALIZAÇÃO PADRÃO DO CARRINHO */
                <>
                  {/* Card de Resumo Financeiro e Economia IA */}
                  <div className="bg-gradient-to-br from-slate-900 to-slate-800 text-white rounded-3xl p-4 shadow-lg">
                    <div className="flex items-center justify-between">
                      <div>
                        <span className="text-xs text-slate-400">Total Estimado no Caixa</span>
                        <div className="text-3xl font-black tracking-tight mt-0.5">
                          {formatBRL(cartSummary.total)}
                        </div>
                      </div>
                      {cartSummary.estimatedSavings > 0 && (
                        <div className="bg-emerald-500/20 border border-emerald-500/40 rounded-2xl px-3 py-2 text-right">
                          <span className="text-[10px] font-bold uppercase text-emerald-300 block">
                            Economia IA
                          </span>
                          <span className="text-sm font-extrabold text-emerald-400">
                            -{formatBRL(cartSummary.estimatedSavings)}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Lista de Itens no Carrinho */}
                  <div className="space-y-2.5">
                    {cart.map((item) => {
                      const itemSavings = ((item.avgPrice || item.price) - item.price) * item.qty;
                      return (
                        <div
                          key={item.ean}
                          className="bg-white p-3.5 rounded-2xl border border-slate-200/90 shadow-sm flex items-center justify-between gap-3"
                        >
                          <div className="flex-1 min-w-0">
                            <h4 className="font-bold text-sm text-slate-900 truncate">{item.name}</h4>
                            <div className="flex items-center gap-2 mt-1">
                              <span className="text-xs font-semibold text-slate-600">
                                {formatBRL(item.price)} /un
                              </span>
                              {itemSavings > 0.05 && (
                                <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded">
                                  Economia {formatBRL(itemSavings)}
                                </span>
                              )}
                            </div>
                          </div>

                          {/* Controle de Quantidade */}
                          <div className="flex flex-col items-end gap-1.5">
                            <span className="font-extrabold text-sm text-slate-900">
                              {formatBRL(item.price * item.qty)}
                            </span>
                            <div className="flex items-center gap-2 bg-slate-100 rounded-xl p-1">
                              <button
                                onClick={() => updateCartQty(item.ean, -1)}
                                className="w-6 h-6 rounded-lg bg-white shadow-sm flex items-center justify-center text-slate-700 hover:text-red-600"
                                aria-label="Diminuir quantidade"
                              >
                                {item.qty === 1 ? <Trash2 className="w-3.5 h-3.5" /> : <Minus className="w-3.5 h-3.5" />}
                              </button>
                              <span className="text-xs font-bold w-4 text-center">{item.qty}</span>
                              <button
                                onClick={() => updateCartQty(item.ean, 1)}
                                className="w-6 h-6 rounded-lg bg-white shadow-sm flex items-center justify-center text-slate-700 hover:text-emerald-600"
                                aria-label="Aumentar quantidade"
                              >
                                <Plus className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Ações de Finalização */}
                  <div className="pt-2 space-y-2">
                    <button
                      onClick={() => setCheckoutMode(true)}
                      className="w-full bg-slate-900 hover:bg-slate-800 text-white font-bold py-3.5 rounded-2xl text-sm flex items-center justify-center gap-2 shadow-md transition"
                    >
                      <Barcode className="w-4 h-4 text-emerald-400" />
                      Abrir Modo Caixa (Esteira)
                    </button>
                    <button
                      onClick={handleFinishPurchase}
                      className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-bold py-3.5 rounded-2xl text-sm flex items-center justify-center gap-2 shadow-md transition"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      Finalizar Compra e Salvar Nota
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {/* ================================================================ */}
          {/* ABA 3: BLOCO DE NOTAS & LISTAS INTELIGENTES (IA)                 */}
          {/* ================================================================ */}
          {activeTab === 'notes' && (
            <div className="notes-layout space-y-4 lg:grid lg:grid-cols-2 lg:gap-6 lg:space-y-0">
              {/* Criar Nova Nota */}
              <div className="bg-white p-3 rounded-2xl border border-slate-200 shadow-sm flex gap-2">
                <input
                  type="text"
                  value={newNoteTitle}
                  onChange={(e) => setNewNoteTitle(e.target.value)}
                  placeholder="Nova lista (ex: Churrasco Fim de Semana)..."
                  className="flex-1 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
                <button
                  onClick={handleCreateNote}
                  className="bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1 shrink-0"
                >
                  <Plus className="w-4 h-4" /> Criar
                </button>
              </div>

              {/* Abas das Notas Salvas */}
              <div className="flex gap-2 overflow-x-auto pb-1">
                {notes.map((note) => (
                  <button
                    key={note.id}
                    onClick={() => {
                      setActiveNoteId(note.id);
                      setNewListItemName('');
                    }}
                    className={`px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap border transition ${
                      activeNote?.id === note.id
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {note.title}
                  </button>
                ))}
              </div>

              {/* Editor Inteligente da Nota Selecionada */}
              {activeNote && (
                <div className="bg-white rounded-3xl p-4 sm:p-5 border border-slate-200 shadow-sm space-y-4 lg:col-span-2">
                  <div className="flex items-center justify-between">
                    <h3 className="font-bold text-base text-slate-900">{activeNote.title}</h3>
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-slate-400">{activeNote.updatedAt}</span>
                      <button
                        type="button"
                        onClick={handleClearActiveNoteItems}
                        disabled={activeNote.items.length === 0}
                        aria-label="Limpar produtos desta lista"
                        title="Limpar produtos da lista"
                        className="p-2 rounded-lg text-slate-500 hover:text-amber-700 hover:bg-amber-50 disabled:opacity-30 disabled:hover:bg-transparent"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={handleDeleteActiveNote}
                        aria-label="Excluir esta lista"
                        title="Excluir lista"
                        className="p-2 rounded-lg text-slate-500 hover:text-red-700 hover:bg-red-50"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  <section className="rounded-2xl border border-sky-100 bg-sky-50/70 p-3 space-y-3">
                    <div>
                      <h4 className="text-xs font-bold text-slate-800">Comparar mercados próximos</h4>
                      <p className="text-[10px] text-slate-500 mt-0.5">
                        Usa preços registrados por usuários nos últimos 30 dias.
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <select
                        value={nearbyRadius}
                        onChange={(event) => setNearbyRadius(Number(event.target.value))}
                        aria-label="Raio da busca por mercados"
                        className="bg-white border border-slate-200 rounded-xl px-2 text-xs text-slate-700"
                      >
                        <option value={1000}>1 km</option>
                        <option value={3000}>3 km</option>
                        <option value={5000}>5 km</option>
                        <option value={10000}>10 km</option>
                      </select>
                      <button
                        type="button"
                        onClick={handleCompareNearby}
                        disabled={isComparingNearby || activeNote.items.length === 0}
                        className="flex-1 bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-white rounded-xl px-3 py-2 text-xs font-bold transition"
                      >
                        {isComparingNearby ? 'Buscando...' : 'Usar minha localização'}
                      </button>
                    </div>
                    {nearbyError && <p role="alert" className="text-xs text-red-700">{nearbyError}</p>}

                    {nearbyResults && (nearbyResults.stores.length === 0 ? (
                      <p className="text-xs text-slate-600 bg-white rounded-xl p-3">
                        Ainda não há preços recentes de usuários nessa região. Leituras feitas na loja com localização permitida alimentarão esta busca.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {nearbyResults.stores.map((store) => (
                          <article key={store.id} className="bg-white rounded-xl border border-slate-200 p-3 space-y-2">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <h5 className="text-xs font-bold text-slate-900 truncate">{store.name}</h5>
                                <p className="text-[10px] text-slate-500">
                                  {store.distanceMeters < 1000
                                    ? `${store.distanceMeters} m`
                                    : `${(store.distanceMeters / 1000).toFixed(1)} km`}
                                  {' · '}{store.matchedItems}/{store.totalItems} produtos com preço
                                </p>
                              </div>
                              <div className="text-right shrink-0">
                                <p className="text-sm font-extrabold text-emerald-700">{formatBRL(store.knownSubtotal)}</p>
                                <p className="text-[9px] text-slate-400">
                                  {store.coveragePercent === 100 ? 'total estimado' : 'subtotal conhecido'}
                                </p>
                              </div>
                            </div>
                            <div className="space-y-1 border-t border-slate-100 pt-2">
                              {store.items.filter((item) => item.available).map((item) => (
                                <div key={`${store.id}-${item.name}`} className="flex items-center justify-between gap-2 text-[10px]">
                                  <span className="text-slate-600 truncate">{item.qty}x {item.name}</span>
                                  <span className="text-right shrink-0">
                                    <span className="font-semibold text-slate-800">{formatBRL(item.subtotal)}</span>
                                    <span className="block text-[9px] text-slate-400">
                                      {formatBRL(item.unitPrice)}/un · {item.sampleCount} leitura(s) · {new Date(item.latestObservedAt).toLocaleDateString('pt-BR')}
                                    </span>
                                  </span>
                                </div>
                              ))}
                            </div>
                            {store.missingItems.length > 0 && (
                              <p className="text-[10px] text-amber-700">
                                Sem preço: {store.missingItems.join(', ')}
                              </p>
                            )}
                            <p className="text-[9px] text-slate-400">
                              Preços observados; valores e disponibilidade podem ter mudado.
                            </p>
                          </article>
                        ))}
                      </div>
                    ))}
                  </section>

                  {/* Inclusão direta de produtos na lista */}
                  <div className="space-y-2">
                    <label htmlFor="new-list-item" className="text-xs font-semibold text-slate-600 block">
                      Adicionar produto à lista:
                    </label>
                    <div className="flex gap-2">
                      <input
                        id="new-list-item"
                        type="text"
                        value={newListItemName}
                        onChange={(event) => setNewListItemName(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault();
                            handleAddNoteItem();
                          }
                        }}
                        placeholder="Ex: Leite, arroz, detergente..."
                        className="flex-1 min-w-0 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      />
                      <button
                        type="button"
                        onClick={handleAddNoteItem}
                        disabled={!newListItemName.trim()}
                        className="bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1 shrink-0"
                      >
                        <Plus className="w-4 h-4" /> Adicionar
                      </button>
                    </div>
                  </div>

                  {/* Campo de Texto Livre */}
                  <div className="space-y-2">
                    <label className="text-xs font-semibold text-slate-600 block">
                      Escreva livremente o que precisa comprar:
                    </label>
                    <textarea
                      rows={3}
                      value={noteTextInput}
                      onChange={(e) => setNoteTextInput(e.target.value)}
                      onBlur={async () => {
                        try {
                          await api.patch(`/api/lists/${activeNote.id}`, { rawText: noteTextInput });
                        } catch (error) {
                          showToast(error.message, 'error');
                        }
                      }}
                      placeholder="Ex: Preciso fazer bolo de cenoura e comprar café, arroz e azeite..."
                      className="w-full bg-slate-50 border border-slate-200 rounded-2xl p-3 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500 resize-none"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setNoteTextInput('Preciso fazer bolo de cenoura e comprar café, arroz e azeite.')
                        }
                        className="text-[11px] text-emerald-700 font-semibold hover:underline"
                      >
                        + Testar exemplo "Bolo de cenoura"
                      </button>
                      <button
                        onClick={handleExtractItemsWithAI}
                        disabled={isExtractingAI}
                        className="bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold px-4 py-2.5 rounded-xl flex items-center gap-1.5 shadow transition"
                      >
                        <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
                        {isExtractingAI ? 'Analisando...' : 'Extrair Itens com IA'}
                      </button>
                    </div>
                  </div>

                  {/* Checklist Extraída com Estimativa de Preço */}
                  {activeNote.items.length > 0 && (
                    <div className="pt-3 border-t border-slate-100 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-slate-700">
                          Lista Inteligente ({activeNote.items.length} itens)
                        </span>
                        <span className="text-xs font-extrabold text-emerald-700">
                          Est. Mínima:{' '}
                          {formatBRL(
                            activeNote.items.reduce((sum, it) => sum + it.estPrice * it.qty, 0)
                          )}
                        </span>
                      </div>

                      <div className="space-y-2">
                        {activeNote.items.map((item) => (
                          <div
                            key={item.id}
                            className={`p-2.5 rounded-2xl border flex items-center justify-between gap-2 transition ${
                              item.checked
                                ? 'bg-slate-50 border-slate-200/60 opacity-60'
                                : 'bg-white border-slate-200'
                            }`}
                          >
                            <button
                              onClick={() => toggleNoteItem(item.id)}
                              aria-pressed={item.checked}
                              aria-label={`${item.checked ? 'Desmarcar' : 'Marcar'} ${item.name} como comprado`}
                              className="flex items-center gap-2.5 text-left flex-1 min-w-0"
                            >
                              <div
                                className={`w-5 h-5 rounded-md flex items-center justify-center border shrink-0 ${
                                  item.checked
                                    ? 'bg-emerald-500 border-emerald-500 text-white'
                                    : 'border-slate-300 bg-white'
                                }`}
                              >
                                {item.checked && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                              </div>
                              <div className="truncate">
                                <p
                                  className={`text-xs font-semibold truncate ${
                                    item.checked ? 'line-through text-slate-400' : 'text-slate-800'
                                  }`}
                                >
                                  {item.qty}x {item.name}
                                </p>
                                <p className="text-[10px] text-emerald-700 font-medium">
                                  {item.ean
                                    ? `Menor preço hist.: ${formatBRL(item.estPrice)}/un`
                                    : `Estimativa inicial: ${formatBRL(item.estPrice)}/un`}
                                </p>
                              </div>
                            </button>

                            {!item.checked && (
                              <button
                                onClick={() => sendNoteItemToCart(item)}
                                title="Adicionar ao carrinho e marcar como comprado"
                                className="bg-emerald-50 hover:bg-emerald-100 text-emerald-700 p-2 rounded-xl text-[11px] font-bold flex items-center gap-1 shrink-0"
                              >
                                <ShoppingCart className="w-3.5 h-3.5" />
                                +Carrinho
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleRemoveNoteItem(item.id)}
                              aria-label={`Remover ${item.name} da lista`}
                              title="Remover produto da lista"
                              className="p-2 rounded-xl text-slate-400 hover:text-red-600 hover:bg-red-50 shrink-0"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* ================================================================ */}
          {/* ABA 4: HISTÓRICO DE NOTAS FISCAIS                                */}
          {/* ================================================================ */}
          {activeTab === 'history' && (
            <div className="history-layout space-y-4 lg:grid lg:grid-cols-2 lg:gap-6 lg:space-y-0">
              {/* Resumo Geral de Economia */}
              <div className="bg-emerald-600 text-white rounded-3xl p-4 shadow-md flex items-center justify-between">
                <div>
                  <span className="text-xs text-emerald-100 font-medium">Economia Acumulada com IA</span>
                  <div className="text-2xl font-black mt-0.5">
                    {formatBRL(invoices.reduce((acc, inv) => acc + (inv.savedAmount || 0), 0))}
                  </div>
                </div>
                <div className="w-12 h-12 rounded-2xl bg-white/15 flex items-center justify-center">
                  <Receipt className="w-6 h-6 text-white" />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                <div>
                  <h2 className="font-bold text-sm text-slate-800">Notas Fiscais Salvas ({invoices.length})</h2>
                  <span className="text-[11px] text-slate-400">Alimentam a IA</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setIsPrivacyModalOpen(true)}
                    className="px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 text-emerald-700 bg-emerald-50 hover:bg-emerald-100 transition"
                  >
                    <Info className="w-4 h-4" /> Privacidade e LGPD
                  </button>
                  <button
                    onClick={handleClearAccountRecords}
                    className="px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 text-rose-700 bg-rose-50 hover:bg-rose-100 transition"
                  >
                    <Trash2 className="w-4 h-4" /> Limpar meus registros
                  </button>
                </div>
              </div>

              {/* Lista de Notas */}
              <div className="space-y-3 lg:col-span-2">
                {invoices.map((inv) => {
                  const isExpanded = expandedInvoiceId === inv.id;
                  return (
                    <div
                      key={inv.id}
                      className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden"
                    >
                      <button
                        onClick={() => setExpandedInvoiceId(isExpanded ? null : inv.id)}
                        aria-expanded={isExpanded}
                        aria-controls={`invoice-${inv.id}`}
                        className="w-full p-4 text-left flex items-center justify-between hover:bg-slate-50/70 transition"
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-sm text-slate-900">{inv.store}</span>
                          </div>
                          <div className="text-xs text-slate-500 mt-0.5">
                            {inv.date} • {inv.items.length} itens • <span className="font-mono">{inv.id}</span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <div className="text-right">
                            <div className="font-extrabold text-sm text-slate-900">{formatBRL(inv.total)}</div>
                            {inv.savedAmount > 0 && (
                              <span className="text-[10px] font-bold text-emerald-600">
                                Economizou {formatBRL(inv.savedAmount)}
                              </span>
                            )}
                          </div>
                          {isExpanded ? (
                            <ChevronUp className="w-4 h-4 text-slate-400" />
                          ) : (
                            <ChevronDown className="w-4 h-4 text-slate-400" />
                          )}
                        </div>
                      </button>

                      {isExpanded && (
                        <div id={`invoice-${inv.id}`} className="px-4 pb-4 pt-2 bg-slate-50 border-t border-slate-100 space-y-2">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                            Itens da Nota Fiscal
                          </p>
                          {inv.items.map((item, idx) => (
                            <div key={idx} className="flex items-center justify-between text-xs">
                              <span className="text-slate-700">
                                <strong className="text-slate-900">{item.qty} {item.unit || 'un'}</strong> {item.name}
                                {item.code && <span className="text-slate-400"> · cód. {item.code}</span>}
                              </span>
                              <span className="font-semibold text-slate-800">
                                {formatBRL(item.qty * item.price)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </main>

        {/* BARRA DE NAVEGAÇÃO INFERIOR FIXA */}
        <nav aria-label="Navegação principal" className="bg-white border-t border-slate-200 px-2 sm:px-6 lg:px-8 py-2 sticky bottom-0 z-30 shadow-[0_-4px_12px_rgba(0,0,0,0.04)]">
          <div className="grid grid-cols-4 gap-1 max-w-2xl lg:max-w-4xl mx-auto">
            <button
              type="button"
              onClick={() => setActiveTab('scanner')}
              aria-current={activeTab === 'scanner' ? 'page' : undefined}
              className={`flex flex-col items-center justify-center py-1.5 rounded-2xl transition ${
                activeTab === 'scanner' ? 'text-emerald-600 bg-emerald-50/80' : 'text-slate-500 hover:text-slate-900'
              }`}
            >
              <ScanBarcode className="w-5 h-5" />
              <span className="text-[11px] font-bold mt-1">Scanner</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('cart')}
              aria-current={activeTab === 'cart' ? 'page' : undefined}
              className={`relative flex flex-col items-center justify-center py-1.5 rounded-2xl transition ${
                activeTab === 'cart' ? 'text-emerald-600 bg-emerald-50/80' : 'text-slate-500 hover:text-slate-900'
              }`}
            >
              <div className="relative">
                <ShoppingCart className="w-5 h-5" />
                {cartSummary.totalItems > 0 && (
                  <span className="absolute -top-1.5 -right-2.5 bg-emerald-600 text-white text-[10px] font-extrabold w-4 h-4 rounded-full flex items-center justify-center">
                    {cartSummary.totalItems}
                  </span>
                )}
              </div>
              <span className="text-[11px] font-bold mt-1">Carrinho</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('notes')}
              aria-current={activeTab === 'notes' ? 'page' : undefined}
              className={`flex flex-col items-center justify-center py-1.5 rounded-2xl transition ${
                activeTab === 'notes' ? 'text-emerald-600 bg-emerald-50/80' : 'text-slate-500 hover:text-slate-900'
              }`}
            >
              <FileText className="w-5 h-5" />
              <span className="text-[11px] font-bold mt-1">Notas IA</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('history')}
              aria-current={activeTab === 'history' ? 'page' : undefined}
              className={`flex flex-col items-center justify-center py-1.5 rounded-2xl transition ${
                activeTab === 'history' ? 'text-emerald-600 bg-emerald-50/80' : 'text-slate-500 hover:text-slate-900'
              }`}
            >
              <History className="w-5 h-5" />
              <span className="text-[11px] font-bold mt-1">Histórico</span>
            </button>
          </div>
        </nav>

        {isPrivacyModalOpen && (
          <div className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
            <div className="bg-white rounded-3xl max-w-lg w-full p-6 shadow-2xl border border-slate-200 space-y-4 max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-lg text-slate-900">Política de Privacidade e LGPD</h3>
                <button
                  type="button"
                  onClick={() => setIsPrivacyModalOpen(false)}
                  className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-700"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="space-y-3 text-sm text-slate-600 leading-relaxed">
                <p>
                  O <strong>SmartCart IA</strong> está comprometido com a proteção da sua privacidade e o rigoroso cumprimento da Lei Geral de Proteção de Dados (LGPD - Lei nº 13.709/2018).
                </p>
                <h4 className="font-semibold text-slate-800 pt-1">1. Dados Coletados e Finalidade</h4>
                <p>
                  Coletamos seu e-mail (para autenticação), listas de compras, recibos/notas fiscais (NFC-e) e, opcionalmente, sua geolocalização ao registrar preços para geolocalizar filiais e permitir comparações precisas em um raio de até 300m.
                </p>
                <h4 className="font-semibold text-slate-800 pt-1">2. Compartilhamento Anônimo de Preços</h4>
                <p>
                  Os preços e produtos observados (via scanner de código de barras, NFC-e ou checkout) alimentam o histórico coletivo de comparação de preços para beneficiar toda a comunidade. <strong>Nenhum dado pessoal ou identificador de usuário</strong> é retornado ou associado publicamente às observações de preços.
                </p>
                <h4 className="font-semibold text-slate-800 pt-1">3. Prazo de Retenção</h4>
                <p>
                  Seus dados são armazenados de forma segura enquanto sua conta estiver ativa. Você tem o direito de solicitar a exclusão permanente de todos os seus registros a qualquer momento através da opção "Apagar meus registros" nas configurações da conta ou encerrando seu cadastro.
                </p>
                <h4 className="font-semibold text-slate-800 pt-1">4. Canal de Exclusão e Suporte</h4>
                <p>
                  Para exercer seus direitos de acesso, retificação ou exclusão de dados conforme a LGPD, entre em contato através do e-mail de suporte <a href="mailto:tecnoactivaware@gmail.com" className="text-emerald-700 font-semibold underline">tecnoactivaware@gmail.com</a> ou escaneie o QR Code de suporte abaixo:
                </p>
                <div className="flex flex-col items-center justify-center pt-2 pb-1">
                  <img src="/qrcode_support.png" alt="QR Code de Suporte" className="w-32 h-32 object-contain rounded-xl border border-slate-200 bg-white p-1 shadow-sm" />
                  <span className="text-xs font-medium text-slate-600 mt-1.5 font-mono">tecnoactivaware@gmail.com</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsPrivacyModalOpen(false)}
                className="w-full bg-slate-900 hover:bg-slate-800 text-white font-bold py-3 rounded-xl transition"
              >
                Entendido
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
