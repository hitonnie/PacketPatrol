type Values = Record<string, string | number>;

function english(text: string, values?: Values): string {
  return values ? text.replace(/\{(\w+)\}/g, (token, key: string) => String(values[key] ?? token)) : text;
}

const englishUi = { language: 'en' as string, t: english };

// Keep the catalog out of the build while the interface is English-only.
export const useLanguage = () => englishUi;
