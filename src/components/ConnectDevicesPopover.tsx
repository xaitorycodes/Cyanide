import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeftRight,
  Bluetooth,
  Check,
  Globe,
  Headphones,
  Laptop,
  MonitorSpeaker,
  RefreshCw,
  Smartphone,
  Unplug,
  X,
} from 'lucide-react';
import { useSocial } from '../context/SocialContext';
import { useYuma } from '../context/YumaContext';
import { isNativeApp, openNativeBluetoothSettings } from '../platform/native';
import type { ConnectDevice, ConnectDeviceType } from '../utils/connectDevices';

interface ConnectDevicesPopoverProps {
  open: boolean;
  onClose: () => void;
  placement?: 'top-right' | 'bottom-right';
  className?: string;
}

function DeviceIcon({
  type,
  hasBluetooth,
  className = 'w-4 h-4',
}: {
  type: ConnectDeviceType;
  hasBluetooth?: boolean;
  className?: string;
}) {
  if (hasBluetooth) return <Headphones className={className} />;
  if (type === 'mobile') return <Smartphone className={className} />;
  if (type === 'desktop') return <Laptop className={className} />;
  return <Globe className={className} />;
}

export const ConnectDevicesPopover: React.FC<ConnectDevicesPopoverProps> = ({
  open,
  onClose,
  placement = 'bottom-right',
  className = '',
}) => {
  const {
    me,
    localDevice,
    connectDevices,
    activeRemoteDevice,
    refreshDevices,
    selectConnectDevice,
    deselectRemoteDevice,
  } = useSocial();
  const { showToast } = useYuma();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [btPromptOpen, setBtPromptOpen] = useState(false);

  useEffect(() => {
    if (!open) {
      setBtPromptOpen(false);
      return;
    }
    void refreshDevices();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (btPromptOpen) setBtPromptOpen(false);
        else onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose, refreshDevices, btPromptOpen]);

  if (!open || typeof document === 'undefined') return null;

  const openBluetoothDeviceSettings = async () => {
    if (isNativeApp()) {
      const opened = openNativeBluetoothSettings();
      if (!opened) showToast('Open Android Bluetooth settings to connect audio devices');
      setBtPromptOpen(false);
      onClose();
      return;
    }
    if (window.yumaDesktop?.openBluetoothSettings) {
      const opened = await window.yumaDesktop.openBluetoothSettings().catch(() => false);
      if (!opened) showToast('Open system Bluetooth settings to connect audio devices');
      setBtPromptOpen(false);
      onClose();
      return;
    }
    showToast('Open your device Bluetooth settings to connect headphones or speakers');
    setBtPromptOpen(false);
    onClose();
  };

  // Ensure the local device always appears and reflects latest local Bluetooth output
  const mergedDevices: ConnectDevice[] = (() => {
    const existingIdx = connectDevices.findIndex((d) => d.deviceId === localDevice.deviceId);
    if (existingIdx >= 0) {
      return connectDevices.map((d, idx) =>
        idx === existingIdx
          ? {
              ...d,
              name: localDevice.name || d.name,
              audioOutputName: localDevice.audioOutputName ?? d.audioOutputName ?? null,
              audioOutputType: localDevice.audioOutputType ?? d.audioOutputType ?? null,
            }
          : d,
      );
    }
    const localPlaceholder: ConnectDevice = {
      deviceId: localDevice.deviceId,
      name: localDevice.name,
      deviceType: localDevice.deviceType,
      isActive: !activeRemoteDevice,
      isPlaying: false,
      volume: 0.8,
      videoId: null,
      trackId: null,
      title: null,
      artist: null,
      album: null,
      artworkUrl: null,
      durationSec: 0,
      positionSec: 0,
      shuffle: false,
      repeatMode: 'off',
      audioOutputName: localDevice.audioOutputName ?? null,
      audioOutputType: localDevice.audioOutputType ?? null,
      lastSeen: Date.now(),
    };
    return [localPlaceholder, ...connectDevices];
  })();

  const controlledId = activeRemoteDevice?.deviceId ?? localDevice.deviceId;
  const desktopPositionClass =
    placement === 'top-right'
      ? 'sm:left-auto sm:translate-x-0 sm:right-5 sm:top-16 sm:bottom-auto'
      : 'sm:left-auto sm:translate-x-0 sm:right-5 sm:bottom-24 sm:top-auto';

  return createPortal(
    <div
      className="fixed inset-0 z-[9999]"
      role="dialog"
      aria-modal="true"
      aria-label="Connect to a device"
    >
      <div
        className="fixed inset-0 bg-black/50"
        onClick={onClose}
        aria-hidden
      />
      <div
        ref={rootRef}
        onClick={(e) => e.stopPropagation()}
        className={`animate-modal-enter fixed z-10 left-3 right-3 bottom-4 mx-auto sm:mx-0 max-w-md sm:w-80 rounded-2xl bg-[#10141f] border border-white/[0.14] shadow-[0_24px_60px_-12px_rgba(0,0,0,0.95)] overflow-hidden text-left cy-safe-bottom ${desktopPositionClass} ${className}`}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/[0.08]">
          <div className="flex items-center gap-2 min-w-0">
            <MonitorSpeaker className="w-4 h-4 text-emerald-300 shrink-0" />
            <span className="text-sm font-bold text-white truncate">Connect to a device</span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => void refreshDevices()}
              className="w-7 h-7 rounded-full flex items-center justify-center text-white/55 hover:text-white hover:bg-white/10 transition"
              title="Refresh devices"
              aria-label="Refresh devices"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="w-7 h-7 rounded-full flex items-center justify-center text-white/55 hover:text-white hover:bg-white/10 transition"
              aria-label="Close devices menu"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {activeRemoteDevice && (
          <div className="mx-3 mt-3 px-3 py-2.5 rounded-xl bg-emerald-500/12 border border-emerald-400/25 space-y-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-emerald-200 truncate">
                  {activeRemoteDevice.isPlaying ? 'Playing on ' : 'Controlling '}
                  {activeRemoteDevice.audioOutputName || activeRemoteDevice.name}
                </p>
                {activeRemoteDevice.audioOutputName ? (
                  <p className="text-[11px] text-emerald-100/70 truncate">
                    {activeRemoteDevice.name}
                    {activeRemoteDevice.title ? ` · ${activeRemoteDevice.title}` : ''}
                  </p>
                ) : (
                  activeRemoteDevice.title && (
                    <p className="text-[11px] text-emerald-100/70 truncate">
                      {activeRemoteDevice.title} · {activeRemoteDevice.artist}
                    </p>
                  )
                )}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  void selectConnectDevice(localDevice.deviceId);
                  onClose();
                }}
                className="flex-1 h-7 px-2.5 rounded-lg bg-emerald-400/20 hover:bg-emerald-400/30 text-[11px] font-semibold text-emerald-100 flex items-center justify-center gap-1.5 transition"
              >
                <ArrowLeftRight className="w-3 h-3" />
                Play here
              </button>
              <button
                type="button"
                onClick={() => {
                  deselectRemoteDevice();
                  onClose();
                }}
                className="h-7 px-2.5 rounded-lg bg-white/10 hover:bg-white/15 text-[11px] font-semibold text-white/85 flex items-center gap-1 transition"
              >
                <Unplug className="w-3 h-3" />
                Deselect
              </button>
            </div>
          </div>
        )}

        <div className="p-2 max-h-64 overflow-y-auto space-y-1">
          {mergedDevices.map((dev) => {
            const isLocal = dev.deviceId === localDevice.deviceId;
            const isSelected = dev.deviceId === controlledId;
            const btName = dev.audioOutputName?.trim() || null;
            const primaryLabel = btName || dev.name;
            const secondaryLine = btName
              ? dev.isPlaying && dev.title
                ? `${dev.name} · Playing: ${dev.title}`
                : isSelected
                  ? `${dev.name} · Active controller`
                  : dev.name
              : dev.isPlaying && dev.title
                ? `Playing: ${dev.title}`
                : isSelected
                  ? 'Active controller'
                  : 'Online · Ready';
            return (
              <button
                key={dev.deviceId}
                type="button"
                onClick={() => {
                  void selectConnectDevice(dev.deviceId);
                  onClose();
                }}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left transition ${
                  isSelected
                    ? 'bg-emerald-500/15 text-emerald-200 ring-1 ring-emerald-400/30'
                    : 'text-white/85 hover:bg-white/[0.06]'
                }`}
              >
                <div
                  className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                    isSelected ? 'bg-emerald-400/20 text-emerald-300' : 'bg-white/[0.06] text-white/65'
                  }`}
                >
                  <DeviceIcon type={dev.deviceType} hasBluetooth={Boolean(btName)} className="w-4 h-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[13px] font-semibold truncate">{primaryLabel}</span>
                    {isLocal && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/10 text-white/65 shrink-0">
                        This device
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-white/50 truncate">{secondaryLine}</p>
                </div>
                {isSelected && <Check className="w-4 h-4 text-emerald-300 shrink-0" />}
              </button>
            );
          })}
        </div>

        <div className="px-2 pb-2 pt-1 border-t border-white/[0.07]">
          {!btPromptOpen ? (
            <button
              type="button"
              onClick={() => setBtPromptOpen(true)}
              className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left text-white/80 hover:text-white hover:bg-white/[0.06] transition"
            >
              <div className="w-8 h-8 rounded-lg bg-[#5865f2]/20 text-indigo-300 flex items-center justify-center shrink-0">
                <Bluetooth className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-semibold truncate">Connect new device via Bluetooth</p>
                <p className="text-[11px] text-white/45 truncate">Pair headphones, speakers, or car audio</p>
              </div>
            </button>
          ) : (
            <div className="m-1 p-3 rounded-xl bg-white/[0.05] border border-white/[0.1] space-y-2.5">
              <div className="flex items-start gap-2.5">
                <Bluetooth className="w-4 h-4 text-cyan-300 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-white">Connect a Bluetooth device</p>
                  <p className="text-[11px] text-white/60 mt-0.5 leading-snug">
                    Open your device&apos;s Bluetooth settings to pair or switch headphones, speakers, or car audio.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void openBluetoothDeviceSettings()}
                  className="flex-1 h-8 px-3 rounded-lg bg-cyan-400/20 hover:bg-cyan-400/30 text-xs font-semibold text-cyan-100 transition"
                >
                  Open Bluetooth settings
                </button>
                <button
                  type="button"
                  onClick={() => setBtPromptOpen(false)}
                  className="h-8 px-3 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-white/80 transition"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>

        {(!me || mergedDevices.length <= 1) && (
          <p className="px-4 py-2.5 border-t border-white/[0.07] text-[11px] text-white/45 leading-snug">
            {me
              ? 'Open Cyanide on another PC, phone, or browser signed into the same account to control it here.'
              : 'Sign in with Discord to control and transfer playback across your devices.'}
          </p>
        )}
      </div>
    </div>,
    document.body,
  );
};
