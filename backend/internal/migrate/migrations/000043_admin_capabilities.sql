ALTER TABLE admin_users
    ADD COLUMN permissions JSON NULL AFTER role;
