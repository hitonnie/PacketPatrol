import { createContext, useCallback, useContext, useEffect, useId, useState, type ReactNode } from 'react';
import entries from '../content/translations.json';
import { desktop } from '../core/platform';

const localeNames = [
  ['en', 'English'], ['fr', 'Français'], ['zh-CN', '简体中文'], ['es', 'Español'],
  ['it', 'Italiano'], ['ja', '日本語'], ['ru', 'Русский'], ['pt-PT', 'Português'],
] as const;
export type Locale = typeof localeNames[number][0];
type Values = Record<string, string | number>;
const preferenceKey = 'packet-patrol-language';
const catalog: Record<string, string[]> = entries;
const LanguageContext = createContext({ language: 'en' as Locale, setLanguage: (_: Locale) => {}, t: (text: string, _values?: Values) => text });
export const useLanguage = () => useContext(LanguageContext);

function supported(candidate?: string | null): Locale | undefined {
  return localeNames.find(([id]) => id.toLowerCase() === candidate?.toLowerCase() || id.split('-')[0] === candidate?.split('-')[0].toLowerCase())?.[0];
}

function initialLanguage(): Locale {
  const fromLink = new URLSearchParams(window.location.search).get('lang');
  let saved: string | null = null;
  try { saved = localStorage.getItem(preferenceKey); } catch { /* file or private browser */ }
  return supported(fromLink) ?? supported(saved) ?? supported(desktop?.setupLanguage) ?? supported(navigator.language) ?? 'en';
}

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState(initialLanguage);
  const index = localeNames.findIndex(([id]) => id === language) - 1;
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== preferenceKey) return;
      const next = supported(event.newValue);
      if (next) setLanguage(next);
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  useEffect(() => {
    document.documentElement.lang = language;
    try { localStorage.setItem(preferenceKey, language); } catch { /* preference stays in memory */ }
    const url = new URL(window.location.href);
    if (url.searchParams.has('lang') && !desktop) {
      url.searchParams.set('lang', language);
      try { history.replaceState(null, '', url); } catch { /* standalone file */ }
    }
  }, [language]);
  const t = useCallback((text: string, values?: Values) => {
    const translated = catalog[text]?.[index] ?? text;
    return values ? translated.replace(/\{(\w+)\}/g, (token, key: string) => String(values[key] ?? token)) : translated;
  }, [index]);
  return <LanguageContext.Provider value={{ language, setLanguage, t }}>
    {children}
  </LanguageContext.Provider>;
}

export function LanguagePicker({ className }: { className?: string }) {
  const { language, setLanguage, t } = useLanguage();
  const id = useId();
  return <div className={className}>
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <label htmlFor={id}>{t('Language')}</label>
      <select className="w-36 max-w-full" id={id} value={language} onChange={(event) => setLanguage(event.target.value as Locale)}>
        {localeNames.map(([id, name]) => <option key={id} value={id} lang={id}>{name}</option>)}
      </select>
    </div>
    {language !== 'en' && <p className="muted mt-2">{t('Some incident text, the manual, and terminal output are in English.')}</p>}
  </div>;
}
