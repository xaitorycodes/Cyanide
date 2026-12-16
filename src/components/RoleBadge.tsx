import React from 'react';
import { Crown, ShieldCheck } from 'lucide-react';
import type { SocialRole } from '../context/SocialContext';

interface RoleBadgeProps {
  role: SocialRole;
  size?: 'xs' | 'sm';
}

export const RoleBadge: React.FC<RoleBadgeProps> = ({ role, size = 'sm' }) => {
  if (!role) return null;
  const isOwner = role === 'owner';
  const cls =
    size === 'xs'
      ? 'px-1.5 py-0.5 text-[10px] gap-1'
      : 'px-2.5 py-0.5 text-[11px] gap-1.5';

  return (
    <span
      className={`inline-flex items-center rounded-full font-bold uppercase tracking-wider shrink-0 border shadow-sm ${cls} ${
        isOwner
          ? 'bg-gradient-to-r from-amber-400/25 via-yellow-300/20 to-orange-400/25 border-amber-300/50 text-amber-200'
          : 'bg-gradient-to-r from-cyan-400/25 to-violet-400/25 border-cyan-300/45 text-cyan-200'
      }`}
      title={isOwner ? 'Cyanide Owner' : 'Cyanide Staff'}
    >
      {isOwner ? (
        <Crown className={size === 'xs' ? 'w-2.5 h-2.5 text-amber-300' : 'w-3 h-3 text-amber-300'} />
      ) : (
        <ShieldCheck className={size === 'xs' ? 'w-2.5 h-2.5 text-cyan-300' : 'w-3 h-3 text-cyan-300'} />
      )}
      {isOwner ? 'Owner' : 'Staff'}
    </span>
  );
};
