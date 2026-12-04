-- Pixel size read from the file header when an upload is confirmed.
-- Null for images uploaded before this, which keep the 4:3 header frame.
ALTER TABLE "LibraryImage"
ADD COLUMN "width" INTEGER,
ADD COLUMN "height" INTEGER;
