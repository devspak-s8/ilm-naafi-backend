-- Native mobile push tokens (FCM; FCM forwards to APNs on iOS).
--
-- Web Push subscriptions remain in push_subscriptions. A native Flutter app
-- registers its FCM token here after login and removes it on logout.
CREATE TABLE IF NOT EXISTS push_devices (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token       TEXT NOT NULL UNIQUE,
    platform    TEXT NOT NULL CHECK (platform IN ('android', 'ios')),
    device_id   TEXT,
    app_version TEXT,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_push_devices_user_id ON push_devices(user_id);
