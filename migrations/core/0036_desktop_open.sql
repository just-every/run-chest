CREATE TABLE chest_desktop_opens (
 device TEXT NOT NULL REFERENCES chest_device_credentials(device) ON DELETE CASCADE,
 item TEXT NOT NULL REFERENCES chest_records(id) ON DELETE CASCADE,
 expires_at INTEGER NOT NULL,
 PRIMARY KEY (device, item)
);
CREATE INDEX chest_desktop_opens_expiry ON chest_desktop_opens(expires_at);
