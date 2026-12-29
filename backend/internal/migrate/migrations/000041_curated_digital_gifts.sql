UPDATE gift_catalog
SET name = 'Golden Bouquet', emoji = '💐'
WHERE id = 'rose' AND name = 'Rose';

UPDATE gift_catalog
SET name = 'Spotlight Tribute', emoji = '✨'
WHERE id = 'fire' AND name = 'Fire';

UPDATE gift_catalog
SET name = 'Crystal Keepsake', emoji = '💎'
WHERE id = 'diamond' AND name = 'Diamond';

UPDATE gift_catalog
SET name = 'Royal Spotlight', emoji = '👑'
WHERE id = 'crown' AND name = 'Crown';

INSERT IGNORE INTO gift_catalog (id, name, emoji, price_kobo, active) VALUES
    ('serenade', 'Starlight Serenade', '🎶', 250000, TRUE),
    ('celebration', 'Grand Celebration', '🎉', 750000, TRUE),
    ('constellation', 'Constellation of Stars', '🌟', 2000000, TRUE);
