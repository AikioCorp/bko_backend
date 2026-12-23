// Données de référence ajoutées de façon additive (migration 20261223170000_add_panafrican_countries_languages).
// Source unique pour le seed, l'import par lots et les tests.
export const PAN_AFRICAN_CODE = "XA"; // code utilisateur ISO : jamais un vrai pays (PA = Panama)

export const EXTRA_COUNTRIES = [
  { id: "XA", code: "XA", name: "Panafricain", flagEmoji: "🌍" },
  { id: "TG", code: "TG", name: "Togo", flagEmoji: "🇹🇬" },
  { id: "NE", code: "NE", name: "Niger", flagEmoji: "🇳🇪" },
  { id: "SL", code: "SL", name: "Sierra Leone", flagEmoji: "🇸🇱" },
  { id: "LR", code: "LR", name: "Liberia", flagEmoji: "🇱🇷" },
  { id: "GM", code: "GM", name: "Gambie", flagEmoji: "🇬🇲" },
  { id: "MA", code: "MA", name: "Maroc", flagEmoji: "🇲🇦" },
  { id: "CH", code: "CH", name: "Suisse", flagEmoji: "🇨🇭" },
] as const;

export const EXTRA_LANGUAGES = [
  { code: "ff", name: "Peul", nativeName: "Fulfulde" },
  { code: "wo", name: "Wolof", nativeName: "Wolof" },
  { code: "ha", name: "Haoussa", nativeName: "Hausa" },
  { code: "yo", name: "Yoruba", nativeName: "Yorùbá" },
  { code: "ig", name: "Igbo", nativeName: "Igbo" },
  { code: "tw", name: "Twi", nativeName: "Twi" },
  { code: "pcm", name: "Pidgin nigérian", nativeName: "Naijá" },
  { code: "ar", name: "Arabe", nativeName: "العربية" },
  { code: "de", name: "Allemand", nativeName: "Deutsch" },
  { code: "ses", name: "Songhaï", nativeName: "Koyraboro Senni" },
  { code: "tmh", name: "Tamasheq", nativeName: "Tamasheq" },
] as const;
