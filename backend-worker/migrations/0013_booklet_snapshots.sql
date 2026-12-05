ALTER TABLE published_curricula
  ADD COLUMN booklet_snapshot TEXT CHECK (booklet_snapshot IS NULL OR json_valid(booklet_snapshot));
