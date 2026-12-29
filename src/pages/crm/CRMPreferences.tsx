import React from 'react';
import type { User } from '@supabase/supabase-js';
export const defaults = {
  name:'Admin', phone:'', position:'Admin',
  workshop:'FHRCAR Service', branch:'Cabang Utama', hotline:'0882-0079-35047',
  address:'Karanglewas, Banyumas, Jawa Tengah', website:'',
  tagline:'SERVICE BERKALA & KAKI - KAKI MOBIL',
  logo:true, signatures:true, footer:'', tax:0, payment:'cash' as 'cash'|'transfer'|'kredit',
  minStock:5, showCosts:false, summary:true
};
export type Values = typeof defaults;
export const localKey = 'fhrcar.service.settings.local.v2';
export function readPreferences(user: User | null): Values {
  const meta=user?.user_metadata;
  const base={...defaults,name:meta?.name || meta?.full_name || user?.email?.split('@')[0] || 'Admin'};
  let stored=meta?.crmPreferences;
  if (!user) {
    try {
      const current = localStorage.getItem(localKey);
      const legacy = current ? null : localStorage.getItem('dody.crm.settings.local.v1');
      stored=JSON.parse(current || legacy || '{}');
      if (legacy && !current) localStorage.setItem(localKey, JSON.stringify(stored));
    } catch { stored={}; }
  }
  if (stored?.workshop?.trim().toLowerCase() === 'dody kemrenyes') stored = { ...stored, workshop: 'FHRCAR Service' };
  if (stored?.website?.trim().toLowerCase() === 'dodykemrenyes.com') stored = { ...stored, website: '' };
  if (stored?.hotline === '0857-0185-4522') stored = { ...stored, hotline: defaults.hotline };
  if (stored?.address === 'Ajibarang, Banyumas, Jawa Tengah') stored = { ...stored, address: defaults.address };
  const oldTagline = typeof stored?.tagline === 'string' ? stored.tagline.trim().toUpperCase() : '';
  if (
    oldTagline === 'AC MOBIL DAN VARIASI · WORKSHOP & LAYANAN TERPERCAYA' ||
    oldTagline === 'AC MOBIL DAN VARIASI' ||
    oldTagline === 'SPESIALIS AC MOBIL DAN VARIASI' ||
    oldTagline === 'BENGKEL KAKI MOBIL & EMERGENCY 24 JAM'
  ) stored = { ...stored, tagline: defaults.tagline };
  for (const key of Object.keys(defaults) as (keyof Values)[]) {
    if (typeof stored?.[key] === typeof defaults[key]) Object.assign(base,{[key]:stored[key]});
  }
  return base;
}
export const Preferences = React.createContext<Values>(defaults);
export const usePreferences = () => React.useContext(Preferences);

