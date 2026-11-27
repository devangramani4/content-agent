CREATE TABLE IF NOT EXISTS posts (
  id INT AUTO_INCREMENT PRIMARY KEY,
  month CHAR(7) NOT NULL,
  scheduled_at DATETIME NOT NULL,
  topic VARCHAR(255),
  caption TEXT NOT NULL,
  hashtags TEXT,
  image_prompt TEXT,
  image_file VARCHAR(100),
  status ENUM('scheduled','posted','failed') NOT NULL DEFAULT 'scheduled',
  attempts INT NOT NULL DEFAULT 0,
  result TEXT,
  error VARCHAR(500),
  posted_at DATETIME NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX (status, scheduled_at),
  INDEX (month)
);
