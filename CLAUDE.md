# Mobilya MES — çalışma kuralları

- Kullanıcı Türkçe konuşur; arayüz metinleri, hata mesajları, raporlar ve kod yorumları Türkçe olmalıdır (tarih `DD.MM.YYYY HH:mm`, `tr-TR`).
- **Her değişiklikten sonra:** `npm test` çalıştır, testler geçerse değişikliği commit edip `main` dalına push et
  (`git push origin main`). Kullanıcı bunu kalıcı olarak istedi; depodaki uygulama her zaman güncel olmalı.
- Asla commit etme: `node_modules/`, `data/`, `*.db*` (fabrika verisi), kullanıcının yüklediği reçete/Excel dosyaları.
- Kullanıcı uygulamayı kendi Windows bilgisayarında çalıştırır (Node.js 26, derleme araçları yok): yerel derleme gerektiren
  bağımlılık ekleme. Veritabanı Node'un yerleşik `node:sqlite` modülüyle açılır (`src/sqlite.js`).
- Şema değişiklikleri mevcut veritabanlarını bozmamalı: yeni tablo `CREATE TABLE IF NOT EXISTS`, değişen tablolar `src/db.js` → `migrate()`.
- Yapı: `src/services/*` (iş kuralları), `src/server.js` (REST API + roller), `public/app.js` (tek sayfa arayüz), ayrıntılar `README.md`.
