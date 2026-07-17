-- Identity's own database (the reference stack's RFC-0043 §1): Better
-- Auth owns its schema here; the archive (ratchet) and identity never
-- share tables.
CREATE DATABASE ratchet_auth OWNER ratchet;
