-- Seed users (bcrypt hashes)
-- NOTE: Run this in your AUTH_DB_NAME database (default: loan_platform)

INSERT INTO users (full_name, email, password_hash, role, is_active) VALUES
  ('nisys software 12ten','nisys software 12ten','$2a$12$qfELkn0xGg0A5RVWk714K.ybfi0FLj/BFC0JumrRyKGhYncUquyja','admin',1),
  ('Ayesha Analyst','analyst@company.com','$2a$12$bJxHPZ0DyTABRToX7mWQUuG9Drtc27sjEPoadCHZRX3yCx9XU0XeO','analyst',1),
  ('Vikram Viewer','viewer1@company.com','$2a$12$1tocxXN4IcNkT1KFTDXne.UaYLH.ROV.nMnIn.dwr1qTP8f5n6hHq','viewer',1),
  ('Sara Viewer','viewer2@company.com','$2a$12$CFwU8lkpHUTN5fNlRi898.5B49zJc/2qStGlRI4dqtPOKPhZOHbV2','viewer',1)
ON DUPLICATE KEY UPDATE
  full_name=VALUES(full_name),
  password_hash=VALUES(password_hash),
  role=VALUES(role),
  is_active=VALUES(is_active);
