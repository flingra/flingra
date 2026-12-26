ALTER TABLE profiles
    ADD COLUMN show_on_map BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX ix_profiles_map_saved_location
    ON profiles (show_on_map, latitude, longitude);

CREATE INDEX ix_profiles_map_live_location
    ON profiles (show_on_map, live_latitude, live_longitude, location_shared_at);
