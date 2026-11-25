import { useEffect, useRef, useState } from 'react';
import { BrowserMultiFormatReader } from '@zxing/browser';

const EXPECTED_RETRY_ERRORS = new Set(['NotFoundException', 'ChecksumException', 'FormatException']);

export default function BarcodeCamera({ onDetected, onError, scanMode = 'barcode' }) {
  const videoRef = useRef(null);
  const controlsRef = useRef(null);
  const detectedRef = useRef(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let mounted = true;
    const reader = new BrowserMultiFormatReader(undefined, {
      delayBetweenScanAttempts: 250,
      delayBetweenScanSuccess: 500
    });

    reader.decodeFromVideoDevice(undefined, videoRef.current, (result, scanError, controls) => {
      controlsRef.current = controls;
      if (result && !detectedRef.current) {
        detectedRef.current = true;
        controls.stop();
        onDetected(result.getText());
      } else if (scanError && !EXPECTED_RETRY_ERRORS.has(scanError.name) && mounted) {
        setError(scanError.message || 'Não foi possível acessar a câmera.');
        onError?.(scanError.message || 'Não foi possível acessar a câmera.');
      }
    }).then((controls) => {
      controlsRef.current = controls;
      if (!mounted) controls.stop();
    }).catch((scanError) => {
      if (mounted) {
        const message = scanError.message || 'Não foi possível iniciar a câmera.';
        setError(message);
        onError?.(message);
      }
    });

    return () => {
      mounted = false;
      controlsRef.current?.stop();
    };
  }, [onDetected, onError]);

  return (
    <div className="space-y-2">
      <div className="overflow-hidden rounded-2xl bg-black border border-slate-700">
        <video
          ref={videoRef}
          muted
          playsInline
          className="w-full aspect-video object-cover"
          aria-label={scanMode === 'qrcode' ? 'Prévia da câmera para leitura do QR Code' : 'Prévia da câmera para leitura do código de barras'}
        />
      </div>
      {error ? (
        <p role="alert" className="text-xs text-amber-300">{error}</p>
      ) : (
        <p className="text-xs text-slate-300">
          {scanMode === 'qrcode'
            ? 'Aponte a câmera para o QR Code da NFC-e.'
            : 'Aponte a câmera para o código de barras do produto.'}
        </p>
      )}
    </div>
  );
}
