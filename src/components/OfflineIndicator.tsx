import React from 'react';
import { WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../hooks/usePWAInstall';

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div className="fixed top-14 right-4 z-50 liquid-glass rounded-full px-3.5 py-2 flex items-center gap-2 text-xs font-semibold text-amber-200 animate-fade-up">
      <WifiOff className="w-3.5 h-3.5 shrink-0 text-amber-300" />
      <span className="whitespace-nowrap">Offline · downloaded music only</span>
    </div>
  );
};
