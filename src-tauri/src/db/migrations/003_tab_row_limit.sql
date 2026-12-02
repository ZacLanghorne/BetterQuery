-- Add per-tab row_limit override column (NULL => inherit settings.default_row_limit, -1 => Unlimited)
ALTER TABLE tabs ADD COLUMN row_limit INTEGER;
