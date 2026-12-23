-- Migration additive et répétable : aucune ligne existante n'est modifiée ni supprimée.
-- Panafricain = code XA (code utilisateur ISO, jamais attribué à un pays réel ; PA = Panama).
INSERT INTO "Country" ("id", "name", "code", "flagEmoji") VALUES
  ('XA', 'Panafricain', 'XA', '🌍'),
  ('TG', 'Togo', 'TG', '🇹🇬'),
  ('NE', 'Niger', 'NE', '🇳🇪'),
  ('SL', 'Sierra Leone', 'SL', '🇸🇱'),
  ('LR', 'Liberia', 'LR', '🇱🇷'),
  ('GM', 'Gambie', 'GM', '🇬🇲'),
  ('MA', 'Maroc', 'MA', '🇲🇦'),
  ('CH', 'Suisse', 'CH', '🇨🇭')
ON CONFLICT DO NOTHING;

INSERT INTO "Language" ("code", "name", "nativeName") VALUES
  ('ff', 'Peul', 'Fulfulde'),
  ('wo', 'Wolof', 'Wolof'),
  ('ha', 'Haoussa', 'Hausa'),
  ('yo', 'Yoruba', 'Yorùbá'),
  ('ig', 'Igbo', 'Igbo'),
  ('tw', 'Twi', 'Twi'),
  ('pcm', 'Pidgin nigérian', 'Naijá'),
  ('ar', 'Arabe', 'العربية'),
  ('de', 'Allemand', 'Deutsch'),
  ('ses', 'Songhaï', 'Koyraboro Senni'),
  ('tmh', 'Tamasheq', 'Tamasheq')
ON CONFLICT DO NOTHING;
