import {
  Camera,
  CameraOff,
  Crosshair,
  Eye,
  FlipHorizontal,
  HelpCircle,
  Microscope,
  Radio,
  RefreshCw,
  RotateCw,
  Sparkles,
  Video,
  ZoomIn,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

interface CameraMonitorCardProps {
  printerIp: string;
  defaultMjpegUrl: string;
  isPrinting: boolean;
  onAnalyzeSnapshot: (base64Jpeg: string, modeLabel: string) => Promise<string>;
  onOpenExternal: (url: string) => void;
}

type CameraSourceType = 'usb' | 'mjpeg' | 'rtsp';

const RTSP_PRESETS = [
  { label: 'Yoosee 360°', template: 'rtsp://admin:SENHA@192.168.100.X:554/onvif1' },
  { label: 'V380 / V380 Pro', template: 'rtsp://admin:SENHA@192.168.100.X:554/live/ch00_1' },
  { label: 'Thingino (Open-Source)', template: 'rtsp://thingino:thingino@192.168.100.X:554/ch0' },
  { label: 'ICSee / XMeye', template: 'rtsp://admin:SENHA@192.168.100.X:554/user=admin&password=SENHA&channel=1&stream=0.sdp' },
];

export function CameraMonitorCard({
  printerIp,
  defaultMjpegUrl,
  isPrinting,
  onAnalyzeSnapshot,
  onOpenExternal,
}: CameraMonitorCardProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [sourceType, setSourceType] = useState<CameraSourceType>('usb');
  const [usbDevices, setUsbDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [usbActive, setUsbActive] = useState(false);

  const [mjpegUrl, setMjpegUrl] = useState<string>(
    defaultMjpegUrl || `http://${printerIp || '192.168.100.222'}:8080/?action=stream`
  );
  const [mjpegActive, setMjpegActive] = useState(false);

  const [rtspUrl, setRtspUrl] = useState<string>('rtsp://admin:123456@192.168.100.200:554/onvif1');
  const [rtspMjpegRelay, setRtspMjpegRelay] = useState<string>('');
  const [rtspBusy, setRtspBusy] = useState(false);

  const [zoom, setZoom] = useState<number>(1);
  const [rotate180, setRotate180] = useState(false);
  const [mirrorX, setMirrorX] = useState(false);
  const [showCrosshair, setShowCrosshair] = useState(false);
  const [show360Guide, setShow360Guide] = useState(false);

  const [camError, setCamError] = useState<string>('');
  const [analyzing, setAnalyzing] = useState(false);
  const [autoVision, setAutoVision] = useState(false);
  const [lastVisionNote, setLastVisionNote] = useState<string>('');

  const stopUsb = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setUsbActive(false);
  }, []);

  const refreshUsbList = useCallback(async () => {
    try {
      if (!navigator.mediaDevices?.enumerateDevices) return;
      const all = await navigator.mediaDevices.enumerateDevices();
      const cams = all.filter((d) => d.kind === 'videoinput');
      setUsbDevices(cams);
      if (cams.length > 0 && !selectedDeviceId) {
        setSelectedDeviceId(cams[0].deviceId);
      }
    } catch {
      // ignore before permission
    }
  }, [selectedDeviceId]);

  useEffect(() => {
    void refreshUsbList();
    return () => {
      stopUsb();
      void window.electronAPI?.stopRtspCamera();
    };
  }, [refreshUsbList, stopUsb]);

  const startUsbCamera = async (overrideId?: string) => {
    setCamError('');
    stopUsb();
    try {
      const targetId = overrideId ?? selectedDeviceId;
      const stream = await navigator.mediaDevices.getUserMedia({
        video: targetId
          ? { deviceId: { exact: targetId }, width: { ideal: 1280 }, height: { ideal: 720 } }
          : { width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setUsbActive(true);
      await refreshUsbList();
    } catch (err) {
      setCamError(
        `Não foi possível abrir a câmera/microscópio USB: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  const handleStartRtsp = async () => {
    setCamError('');
    if (!window.electronAPI?.startRtspCamera) {
      setCamError('Ponte RTSP requer o app desktop Windows (.exe).');
      return;
    }
    setRtspBusy(true);
    try {
      const res = await window.electronAPI.startRtspCamera(rtspUrl);
      if (res.ok && res.mjpegUrl) {
        setRtspMjpegRelay(res.mjpegUrl);
      } else {
        setCamError(res.error ?? 'Falha ao conectar stream RTSP.');
      }
    } finally {
      setRtspBusy(false);
    }
  };

  const handleStopRtsp = async () => {
    setRtspMjpegRelay('');
    await window.electronAPI?.stopRtspCamera();
  };

  const captureFrameBase64 = useCallback((): string | null => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    if (sourceType === 'usb' && videoRef.current && videoRef.current.videoWidth > 0) {
      canvas.width = Math.min(960, videoRef.current.videoWidth);
      canvas.height = Math.round((canvas.width / videoRef.current.videoWidth) * videoRef.current.videoHeight);
      ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.82).split(',')[1] ?? null;
    }

    if ((sourceType === 'mjpeg' || sourceType === 'rtsp') && imgRef.current && imgRef.current.naturalWidth > 0) {
      try {
        canvas.width = Math.min(960, imgRef.current.naturalWidth);
        canvas.height = Math.round((canvas.width / imgRef.current.naturalWidth) * imgRef.current.naturalHeight);
        ctx.drawImage(imgRef.current, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/jpeg', 0.82).split(',')[1] ?? null;
      } catch {
        setCamError('Snapshot bloqueado por CORS no stream HTTP. Use USB ou ponte RTSP local para análise IA.');
        return null;
      }
    }
    return null;
  }, [sourceType]);

  const handleVisionInspect = useCallback(async () => {
    const b64 = captureFrameBase64();
    if (!b64) {
      setCamError('Ative uma câmera primeiro para capturar imagem para o Agente IA.');
      return;
    }
    setAnalyzing(true);
    setCamError('');
    try {
      const label =
        sourceType === 'usb'
          ? 'Webcam / Microscópio USB'
          : sourceType === 'rtsp'
            ? 'Câmera Lâmpada 360° (RTSP)'
            : 'Stream MJPEG AD5X';
      const summary = await onAnalyzeSnapshot(b64, label);
      setLastVisionNote(summary);
    } finally {
      setAnalyzing(false);
    }
  }, [captureFrameBase64, onAnalyzeSnapshot, sourceType]);

  // Optional auto-inspection every 120s during active print
  useEffect(() => {
    if (!autoVision || !isPrinting) return;
    const isLive =
      (sourceType === 'usb' && usbActive) ||
      (sourceType === 'mjpeg' && mjpegActive) ||
      (sourceType === 'rtsp' && Boolean(rtspMjpegRelay));
    if (!isLive) return;

    const timer = window.setInterval(() => {
      void handleVisionInspect();
    }, 120000);
    return () => window.clearInterval(timer);
  }, [autoVision, isPrinting, sourceType, usbActive, mjpegActive, rtspMjpegRelay, handleVisionInspect]);

  const isLive =
    (sourceType === 'usb' && usbActive) ||
    (sourceType === 'mjpeg' && mjpegActive) ||
    (sourceType === 'rtsp' && Boolean(rtspMjpegRelay));

  const transformCss = `scale(${zoom}) ${mirrorX ? 'scaleX(-1)' : ''} ${rotate180 ? 'rotate(180deg)' : ''}`;

  return (
    <div className="bg-[#1b1e24] border border-[#2f3542] rounded-xl p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Camera className="w-4 h-4 text-[#00c978]" />
          <h3 className="text-[14px] font-bold text-white">
            Monitor Visual Real — Webcam, Microscópio USB ou Câmera Lâmpada 360°
          </h3>
        </div>
        <button
          onClick={() => setShow360Guide((v) => !v)}
          className="flex items-center gap-1 px-2.5 py-1 rounded bg-[#252932] hover:bg-[#313744] text-[11px] text-[#38bdf8] cursor-pointer"
        >
          <HelpCircle className="w-3.5 h-3.5" />
          <span>{show360Guide ? 'Ocultar Guia 360°' : 'Como libertar Câmera Lâmpada 360°'}</span>
        </button>
      </div>

      {/* Guide for liberating 360 Bulb Camera without Chinese app */}
      {show360Guide && (
        <div className="bg-[#14161a] border border-[#38bdf8]/35 rounded-lg p-3.5 text-[11px] text-[#cbd5e1] space-y-2">
          <div className="font-semibold text-[#7dd3fc]">
            Guia: Usar Câmera de Lâmpada 360° ou Microscópio USB SEM app chinês tosco
          </div>
          <p>
            <b>1) Microscópio USB / Webcam (Mais fácil e melhor p/ 1ª camada):</b> plugue no USB do Windows (funciona
            agora na aba <i>USB</i> abaixo com zoom 4× no bico) — ou, após instalar o <b>Z-Mod</b>, plugue direto na
            porta USB da AD5X e abra em <code>http://{printerIp || '192.168.100.222'}:8080/?action=stream</code>.
          </p>
          <p>
            <b>2) Câmera Lâmpada 360° via RTSP (sem abrir a câmera):</b> muitas Yoosee / V380 / ICSee já liberam stream{' '}
            <code>rtsp://</code> na rede local (em V380 basta criar um arquivo <code>ceshi.ini</code> no MicroSD com{' '}
            <code>[CONST_PARAM] rtsp=1</code>; na Yoosee basta ativar RTSP/ONVIF uma vez e depois bloquear internet da
            câmera no roteador).
          </p>
          <p>
            <b>3) Firmware Open-Source Thingino (100% livre de nuvem):</b> se sua lâmpada 360° usar chip{' '}
            <b>Ingenic T20/T21/T31/T40</b> (super comum nas lâmpadas baratas), você instala o firmware{' '}
            <b>Thingino</b> via cartão MicroSD e ela vira uma câmera IP local profissional com MJPEG, RTSP, ONVIF e
            controle PTZ 360° direto pelo navegador!
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            <button
              onClick={() => onOpenExternal('https://github.com/themactep/thingino-firmware')}
              className="px-2.5 py-1 rounded bg-[#232833] hover:bg-[#2d3442] text-[#34d399] font-mono-num text-[10px] cursor-pointer"
            >
              Abrir Thingino Firmware (GitHub) ↗
            </button>
            <button
              onClick={() => onOpenExternal('https://openipc.org/')}
              className="px-2.5 py-1 rounded bg-[#232833] hover:bg-[#2d3442] text-[#7dd3fc] font-mono-num text-[10px] cursor-pointer"
            >
              Abrir OpenIPC (GitHub) ↗
            </button>
          </div>
        </div>
      )}

      {/* Source Tabs */}
      <div className="grid grid-cols-3 gap-1.5 bg-[#131519] p-1 rounded-lg border border-[#2b303a] text-[11px]">
        <button
          onClick={() => {
            setSourceType('usb');
            setMjpegActive(false);
          }}
          className={`py-1.5 rounded font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
            sourceType === 'usb' ? 'bg-[#282d38] text-[#00c978]' : 'text-[#8c95a6] hover:text-white'
          }`}
        >
          <Microscope className="w-3.5 h-3.5" />
          <span>Webcam / Microscópio USB</span>
        </button>
        <button
          onClick={() => {
            stopUsb();
            setSourceType('mjpeg');
          }}
          className={`py-1.5 rounded font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
            sourceType === 'mjpeg' ? 'bg-[#282d38] text-[#00c978]' : 'text-[#8c95a6] hover:text-white'
          }`}
        >
          <Video className="w-3.5 h-3.5" />
          <span>AD5X Z-Mod / Thingino (MJPEG)</span>
        </button>
        <button
          onClick={() => {
            stopUsb();
            setMjpegActive(false);
            setSourceType('rtsp');
          }}
          className={`py-1.5 rounded font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
            sourceType === 'rtsp' ? 'bg-[#282d38] text-[#00c978]' : 'text-[#8c95a6] hover:text-white'
          }`}
        >
          <Radio className="w-3.5 h-3.5" />
          <span>Lâmpada 360° (RTSP Local)</span>
        </button>
      </div>

      {/* Source Controls */}
      {sourceType === 'usb' && (
        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          <select
            value={selectedDeviceId}
            onChange={(e) => {
              setSelectedDeviceId(e.target.value);
              if (usbActive) void startUsbCamera(e.target.value);
            }}
            className="flex-1 min-w-[200px] bg-[#131519] border border-[#323846] rounded px-2.5 py-1.5 text-white text-[11px]"
          >
            {usbDevices.length === 0 ? (
              <option value="">Clique em "Ligar Câmera USB" para listar webcams/microscópios</option>
            ) : (
              usbDevices.map((d, idx) => (
                <option key={d.deviceId || idx} value={d.deviceId}>
                  {d.label || `Câmera / Microscópio USB #${idx + 1}`}
                </option>
              ))
            )}
          </select>
          <button
            onClick={() => void refreshUsbList()}
            title="Atualizar lista de câmeras USB"
            className="p-1.5 rounded bg-[#252932] hover:bg-[#313744] text-[#cbd5e1] cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
          {usbActive ? (
            <button
              onClick={stopUsb}
              className="px-3 py-1.5 rounded bg-[#ef4444]/20 border border-[#ef4444]/50 text-[#fca5a5] font-semibold text-[11px] flex items-center gap-1.5 cursor-pointer"
            >
              <CameraOff className="w-3.5 h-3.5" />
              <span>Desligar</span>
            </button>
          ) : (
            <button
              onClick={() => void startUsbCamera()}
              className="px-3.5 py-1.5 rounded bg-[#00b36b] hover:bg-[#00c978] text-[#0c1410] font-semibold text-[11px] flex items-center gap-1.5 cursor-pointer"
            >
              <Camera className="w-3.5 h-3.5" />
              <span>Ligar Câmera / Microscópio USB</span>
            </button>
          )}
        </div>
      )}

      {sourceType === 'mjpeg' && (
        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          <input
            type="text"
            value={mjpegUrl}
            onChange={(e) => setMjpegUrl(e.target.value)}
            placeholder={`http://${printerIp || '192.168.100.222'}:8080/?action=stream`}
            className="flex-1 min-w-[220px] bg-[#131519] border border-[#323846] rounded px-2.5 py-1.5 font-mono-num text-[11px] text-white"
          />
          <button
            onClick={() => setMjpegUrl(`http://${printerIp || '192.168.100.222'}:8080/?action=stream`)}
            className="px-2.5 py-1.5 rounded bg-[#252932] hover:bg-[#313744] text-[11px] text-[#9aa3b2] hover:text-white cursor-pointer"
          >
            Usar IP da AD5X (:8080)
          </button>
          <button
            onClick={() => setMjpegActive((v) => !v)}
            className={`px-3.5 py-1.5 rounded font-semibold text-[11px] cursor-pointer ${
              mjpegActive
                ? 'bg-[#ef4444]/20 border border-[#ef4444]/50 text-[#fca5a5]'
                : 'bg-[#00b36b] hover:bg-[#00c978] text-[#0c1410]'
            }`}
          >
            {mjpegActive ? 'Parar Stream' : 'Abrir MJPEG'}
          </button>
        </div>
      )}

      {sourceType === 'rtsp' && (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-1.5">
            {RTSP_PRESETS.map((p) => (
              <button
                key={p.label}
                onClick={() => setRtspUrl(p.template)}
                className="px-2 py-0.5 rounded bg-[#232732] hover:bg-[#2f3544] border border-[#323846] text-[10px] text-[#cbd5e1] cursor-pointer"
              >
                {p.label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={rtspUrl}
              onChange={(e) => setRtspUrl(e.target.value)}
              placeholder="rtsp://admin:senha@192.168.100.200:554/onvif1"
              className="flex-1 min-w-[220px] bg-[#131519] border border-[#323846] rounded px-2.5 py-1.5 font-mono-num text-[11px] text-white"
            />
            {rtspMjpegRelay ? (
              <button
                onClick={() => void handleStopRtsp()}
                className="px-3 py-1.5 rounded bg-[#ef4444]/20 border border-[#ef4444]/50 text-[#fca5a5] font-semibold text-[11px] cursor-pointer"
              >
                Parar Ponte RTSP
              </button>
            ) : (
              <button
                onClick={() => void handleStartRtsp()}
                disabled={rtspBusy}
                className="px-3.5 py-1.5 rounded bg-[#00b36b] hover:bg-[#00c978] disabled:opacity-50 text-[#0c1410] font-semibold text-[11px] cursor-pointer"
              >
                {rtspBusy ? 'Conectando...' : 'Conectar RTSP (via FFmpeg)'}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Video Viewport + Nozzle Inspection Overlay */}
      <div className="relative w-full aspect-video max-h-[340px] bg-[#0f1115] border border-[#2b303a] rounded-lg overflow-hidden flex items-center justify-center">
        {sourceType === 'usb' && (
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            style={{ transform: transformCss }}
            className={`w-full h-full object-contain transition-transform ${usbActive ? 'block' : 'hidden'}`}
          />
        )}

        {sourceType === 'mjpeg' && mjpegActive && (
          <img
            ref={imgRef}
            src={mjpegUrl}
            crossOrigin="anonymous"
            alt="Stream MJPEG AD5X"
            style={{ transform: transformCss }}
            onError={() => setCamError('Não foi possível carregar o stream MJPEG nessa URL.')}
            className="w-full h-full object-contain transition-transform"
          />
        )}

        {sourceType === 'rtsp' && rtspMjpegRelay && (
          <img
            ref={imgRef}
            src={rtspMjpegRelay}
            crossOrigin="anonymous"
            alt="Stream RTSP Lâmpada 360"
            style={{ transform: transformCss }}
            className="w-full h-full object-contain transition-transform"
          />
        )}

        {!isLive && (
          <div className="text-center space-y-1.5 p-6">
            <Camera className="w-8 h-8 text-[#4b5563] mx-auto" />
            <div className="text-[12px] font-medium text-[#9aa3b2]">Câmera em espera</div>
            <div className="text-[11px] text-[#6c7586] max-w-md">
              Conecte uma <b>Webcam USB</b>, <b>Microscópio Digital USB</b> focado no bico ou <b>Câmera Lâmpada 360°</b>{' '}
              para monitorar em tempo real e usar detecção de falhas por IA local (Ollama).
            </div>
          </div>
        )}

        {isLive && showCrosshair && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="w-24 h-24 rounded-full border border-[#00c978]/70 relative">
              <div className="absolute left-1/2 top-0 bottom-0 w-px bg-[#00c978]/60" />
              <div className="absolute top-1/2 left-0 right-0 h-px bg-[#00c978]/60" />
            </div>
          </div>
        )}

        {/* Live Badge + Optical Tools */}
        {isLive && (
          <div className="absolute bottom-2 left-2 right-2 flex flex-wrap items-center justify-between gap-2 bg-[#14161a]/85 backdrop-blur px-2.5 py-1.5 rounded-md border border-[#313642] text-[11px]">
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[#00c978] animate-pulse" />
              <span className="font-mono-num text-[#34d399] font-semibold">AO VIVO</span>
              <span className="text-[#6c7586]">|</span>
              <ZoomIn className="w-3.5 h-3.5 text-[#9aa3b2]" />
              {[1, 2, 3, 4].map((z) => (
                <button
                  key={z}
                  onClick={() => setZoom(z)}
                  className={`px-1.5 py-0.5 rounded font-mono-num text-[10px] cursor-pointer ${
                    zoom === z ? 'bg-[#00b36b] text-[#0c1410] font-bold' : 'text-[#cbd5e1] hover:bg-[#2a2f3a]'
                  }`}
                >
                  {z}×
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setMirrorX((v) => !v)}
                title="Espelhar horizontalmente"
                className={`p-1 rounded cursor-pointer ${mirrorX ? 'bg-[#00b36b]/25 text-[#34d399]' : 'text-[#9aa3b2] hover:text-white'}`}
              >
                <FlipHorizontal className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => setRotate180((v) => !v)}
                title="Girar 180° (montagem invertida)"
                className={`p-1 rounded cursor-pointer ${rotate180 ? 'bg-[#00b36b]/25 text-[#34d399]' : 'text-[#9aa3b2] hover:text-white'}`}
              >
                <RotateCw className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => setShowCrosshair((v) => !v)}
                title="Mira central do bico (ótimo p/ microscópio USB)"
                className={`p-1 rounded cursor-pointer ${showCrosshair ? 'bg-[#00b36b]/25 text-[#34d399]' : 'text-[#9aa3b2] hover:text-white'}`}
              >
                <Crosshair className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Ollama Vision AI Inspection Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-[#14161a] border border-[#2b303a] rounded-lg px-3 py-2.5">
        <div className="flex items-center gap-2 text-[11px] text-[#cbd5e1]">
          <Eye className="w-4 h-4 text-[#00c978]" />
          <span>Inspeção Visual IA (Ollama local — detecta espaguete, warping e bolhas no bico)</span>
        </div>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-1.5 text-[11px] text-[#9aa3b2] cursor-pointer">
            <input
              type="checkbox"
              checked={autoVision}
              onChange={(e) => setAutoVision(e.target.checked)}
              className="accent-[#00b36b]"
            />
            <span>Auto (2 min)</span>
          </label>
          <button
            onClick={() => void handleVisionInspect()}
            disabled={analyzing || !isLive}
            className="px-3 py-1.5 rounded bg-[#00b36b] hover:bg-[#00c978] disabled:opacity-40 text-[#0c1410] font-semibold text-[11px] flex items-center gap-1.5 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>{analyzing ? 'Analisando frame...' : 'Analisar Câmera com IA'}</span>
          </button>
        </div>
      </div>

      {camError && (
        <div className="text-[11px] bg-[#ef4444]/12 border border-[#ef4444]/40 text-[#fca5a5] rounded-md px-3 py-2">
          {camError}
        </div>
      )}

      {lastVisionNote && (
        <div className="text-[11px] bg-[#00b36b]/10 border border-[#00b36b]/35 text-[#d1fae5] rounded-md px-3 py-2 whitespace-pre-wrap">
          <strong className="text-[#34d399]">Última Inspeção Visual IA:</strong> {lastVisionNote}
        </div>
      )}
    </div>
  );
}
