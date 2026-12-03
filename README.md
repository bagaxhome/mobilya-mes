# Mobilya MES — Üretim, Stok, Sevkiyat ve Günlük Excel Mutabakat Sistemi

`[FABRİKA ADI]` mobilya üretim tesisi için uçtan uca **Üretim Yürütme Sistemi (MES)**:
Hammadde kabulü → **Ebatlama** → **Kenar Bantlama** → **Lazer/CNC Delik** → **Paketleme** → **Mamul Depo** → **Kargo/Sevkiyat çıkışı**
ve günlük yüklenen Excel sevk listesinin mamul stokla **anlık mutabakatı**.

```bash
npm install       # Node.js 22.13 veya üzeri gerekir (Visual Studio/derleme gerekmez)
npm run seed      # (deneme) veritabanını yedekleyip sıfırlar + parça bazlı örnek veriler
npm run bos       # (gerçek kullanım) yedekleyip sıfırlar, yalnızca admin / admin123 ile boş başlar
npm run recete -- "C:\yol\RECETE.xlsx"   # fabrika reçete Excel'ini aktarır (arayüzden de yapılabilir)
npm start         # http://localhost:3000
npm test          # uçtan uca API testleri (6 senaryo)
```

| Ortam değişkeni | Varsayılan | Açıklama |
|---|---|---|
| `PORT` | `3000` | HTTP portu |
| `FABRIKA_ADI` | `[FABRİKA ADI]` | Arayüz, rapor ve etiketlerde görünen fabrika adı |
| `DB_FILE` | `data/mes.db` | SQLite veritabanı dosyası (yedekleme için bu dosyayı kopyalamanız yeterli) |
| `ADMIN_PASSWORD` | — | Boş veritabanı ilk açıldığında `admin` kullanıcısının şifresi (verilmezse `admin123`) |
| `TRUST_PROXY` | — | Bulut barındırmada (Render vb.) `1`: yük dengeleyicinin ilettiği gerçek istemci IP'si kullanılır |

**İnternette yayınlama (Render):** Render'da *New → Blueprint* deyip bu depoyu seçin; `render.yaml` hizmeti kurar ve
`ADMIN_PASSWORD` ile `FABRIKA_ADI` değerlerini sorar. Ücretsiz planda kalıcı disk yoktur: her yeniden başlatmada veritabanı
sıfırlanır. Kalıcı veri için `render.yaml` içindeki açıklamaya göre ücretli plan + disk kullanın.

**Örnek kullanıcılar** (ilk kurulumda oluşur — canlıya geçmeden şifreleri değiştirin):

| Kullanıcı | Şifre | Rol |
|---|---|---|
| admin | admin123 | Yönetici |
| planlama | planlama123 | Üretim Planlama |
| ebatlama / bantlama / cnc / paketleme | ebat123 / bant123 / cnc123 / paket123 | İstasyon Operatörü (kendi istasyonu) |
| depo | depo123 | Depo & Sevkiyat Sorumlusu |

---

## 0. Sürüm 2 — Parça Bazlı Üretim, Ürün Kartı ve Sipariş Yönlendirme

**Ürün kartı (ör. `176_B_D2`)** = parçalar (ürün başına adet) + paketleme malzemeleri (koli, petek karton, hırdavat, aparat).
**Parça kartı** = kod, ad, boy × en, bantlı kenarlar (Uzun1/Uzun2/Kısa1/Kısa2), delik, kendi rotası (Ebatlama → Bantlama → CNC) ve malzemesi
(sunta m² = boy × en, bant mt = bantlı kenar uzunlukları — otomatik). Aynı parça kartı birden çok üründe kullanılabilir; ürün düzenlerken
"Parçaları Kopyala" ile başka ürünün tüm parçaları alınabilir.

**İş emri** açılınca her parça için kendi rotasında ayrı istasyon adımları oluşur (ör. ŞİF_1 × 10 → 27 adım). Operatör ekranında her kart bir
**parça işidir** (ölçü, bant kenarları, delik, malzeme). Paketleme, **tüm parçaları hazır olan set sayısı** kadar yapılabilir; fire veren parça için
iş emri detayından **"+ Ek parça"** (fire telafisi) girilir. "Şu an nerede?" ürün adedi bazında **en geride kalan parçaya** göre gösterilir.

**Paketleme sonrası otomatik yönlendirme** (termin sırasına göre açık siparişler):

| Durum | Sonuç |
|---|---|
| Sipariş var, depoda yok | Paketlenen ürün siparişe ayrılır → SEVK-ALANI (sevke hazır) |
| Sipariş yok | Mamul depoya girer (DEPO-GIRIS → "Rafa Yerleştirme") ve stoğa eklenir |
| Sipariş var, üretim fazla | Sipariş kadarı ayrılır, kalanı depoya girer |
| Sipariş açılırken depoda var | Serbest stok anında siparişe ayrılır, kalan üretimden beklenir |

**Siparişler** ekranı: sipariş / ayrılan / sevk edilen / üretimden bekleyen; "Sevk Et" (kısmi sevk desteklenir), "İş emri aç", "Depodan Ayır", iptal
(ayrılan ürünler depoya döner). Excel mutabakatı **"Siparişe Dönüştür"** ile doğrudan siparişe çevrilebilir; mutabakattaki "üretimde" hesabı
açık siparişlerin ihtiyacını düşerek yapılır.

**Reçete Excel içe aktarma** (Ürün Kartları → "Reçete Excel'ini İçe Aktar"): her sayfa bir ürün; `AÇIKLAMA | PARÇA KODU | BOY | EN | ADET | DELİK |
UZUN | UZUN | KISA | KISA` tablosu, `KOLİ ÖLÇÜSÜ`, `PETEK KARTON ÖLÇÜSÜ` ve `ADET | MALZEME İSMİ` hırdavat listesi okunur. DELİK = VAR/CNC → CNC
adımı; UZUN/KISA'da işaret (0,40 / 40 / ?) → bantlama. "1 PLAKA 3 TAKIM" gibi açıklamalar ürün notuna yazılır, İPTAL sayfaları atlanır.
Tekrar yüklemede ürünler güncellenir (çoğaltılmaz). Parça kodları `SAYFA-01, SAYFA-02…` olarak üretilir.

**Yükseltme:** Eski sürüm veritabanı açılışta otomatik taşınır (kullanıcılar, stoklar, iş emirleri, denetim izi korunur; parça tanımı olmayan
eski ürünler eski yöntemle çalışmaya devam eder). Yeni tablolar: `parts`, `part_routes`, `part_materials`, `product_parts`, `orders`, `order_lines`;
`work_order_steps` (part_id, part_qty, extra_qty), `fg_units` (SIPARISE_AYRILDI, order_line_id), `shipments.order_id`.

---

## Sunucuya Kurulum (Ubuntu VPS, 7/24)

1. Ubuntu 24.04 (veya 22.04) sunucu kiralayın — 2 GB RAM yeterli. Sunucunun IP adresini ve root şifresini alın.
2. Alan adı panelinde (Natro → DNS) **A kaydı** ekleyin: ad `mes`, değer = sunucu IP'si.
3. GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained token**:
   yalnızca `mobilya-mes` deposu, izin **Contents: Read-only**. Token'ı kopyalayın.
4. Windows PowerShell'den sunucuya bağlanın: `ssh root@SUNUCU_IP`
5. Kurulum betiğini indirip çalıştırın (token sorulduğunda yapıştırın):
   ```bash
   curl -fsSL -H "Authorization: Bearer TOKEN" -H "Accept: application/vnd.github.raw" https://api.github.com/repos/bagaxhome/mobilya-mes/contents/deploy/kurulum.sh -o kurulum.sh && bash kurulum.sh mes.siteniz.com "Firma Adı"
   ```
Betik Node.js 22, uygulamayı (systemd servisi `mobilya-mes`), nginx, ücretsiz SSL, güvenlik duvarı ve **her gece yedek**
(`/var/backups/mobilya-mes`, 30 gün) kurar. Veri: `/var/lib/mobilya-mes/mes.db`.

- **Güncelleme** (depoya yeni sürüm gönderildikten sonra): `sudo bash /opt/mobilya-mes/deploy/guncelle.sh` — önce yedek alır.
- **Bilgisayardaki veriyi sunucuya taşıma:** bilgisayarda programı kapatın, `data` klasöründeki `mes.db*` dosyalarını
  `scp` ile `/var/lib/mobilya-mes/` içine kopyalayın, `chown mes:mes /var/lib/mobilya-mes/*` ve `systemctl restart mobilya-mes`.
- **Kayıtlar:** `journalctl -u mobilya-mes -f`

---

## 1. Sistem Mimarisi ve Veritabanı Şeması

### 1.1 Mimari

```
┌──────────────────────────── Tarayıcı (masaüstü / tablet / el terminali) ─────────────────────────────┐
│  public/index.html + app.js (SPA, bağımlılıksız)                                                    │
│  Panel · İş Emirleri · Ürün/Reçete · 4 İstasyon Ekranı · Hammadde · Mamul Depo · Sevkiyat ·         │
│  Excel Mutabakat · Denetim İzi · Kullanıcılar · Koli etiketi (Code128, JsBarcode)                   │
└───────────────▲──────────────────────────────────────────────────────────────────────────────────────┘
                │ REST/JSON + Bearer token (12 saat oturum)
┌───────────────┴──────────────── Node.js / Express 5 (src/server.js) ─────────────────────────────────┐
│ Kimlik doğrulama (scrypt), rol yetkilendirme, doğrulama, Türkçe hata yönetimi                       │
│ ┌ services/production.js ─ iş emri, istasyon geçiş kuralları, FIFO hammadde tüketimi, barkod       │
│ ├ services/warehouse.js ── hammadde girişi/sayım, depo kabul, stok, sevk emri, kargo çıkışı        │
│ ├ services/excel.js ────── .xlsx (ExcelJS) / .xls (SheetJS) / .csv okuma, kolon tanıma, dışa aktarım│
│ ├ services/reconcile.js ── günlük Excel ↔ mamul stok mutabakat algoritması                         │
│ ├ services/reports.js ──── panel KPI'ları, Excel/PDF raporlar (PDFKit + DejaVu, Türkçe karakter)   │
│ └ audit.js ─────────────── hash zincirli, değiştirilemez denetim izi                               │
└───────────────▲──────────────────────────────────────────────────────────────────────────────────────┘
                │ node:sqlite — Node.js yerleşik (WAL, foreign keys, ACID transaction; derleme gerekmez)
          ┌─────┴─────┐
          │ SQLite DB │  data/mes.db  (tek dosya; çoklu istemci için WAL modu)
          └───────────┘
```

Tüm stok değiştiren işlemler **tek bir veritabanı transaction'ı** içinde yapılır (ör. istasyon bildirimi =
adım güncelleme + hammadde lot düşümü + hareket logu + mamul barkod üretimi + denetim kaydı; biri başarısızsa hiçbiri yazılmaz).

### 1.2 Tablolar ve İlişkiler

```
stations ─┬─< product_routes >─ products ─┬─< bom_items >── materials ──< material_lots
          │                               │                    │               │
          │                               │                    └──< material_movements >──┐
          │                               ├─< work_orders ──< work_order_steps            │
          │                               │        │  └──────< station_logs               │
          │                               │        └────────────────────────────────────┘ (TUKETIM)
          │                               ├─< fg_units >── locations
          │                               │       └──> shipments ──< shipment_lines >── products
          │                               └─< reconciliation_lines >── reconciliations
users ── sessions                          audit_log (bağımsız, hash zinciri)
```

| Tablo | Amaç | Önemli alanlar |
|---|---|---|
| `stations` | İstasyon tanımı ve anlık durum | `code` (EBATLAMA, BANTLAMA, CNC, PAKETLEME), `seq`, `capacity_per_shift`, `status` (AKTIF/ARIZA/BAKIM/DURDU) |
| `users`, `sessions` | Kullanıcı, rol, oturum | `role` (YONETICI/PLANLAMA/OPERATOR/DEPO), operatörde zorunlu `station_code` |
| `materials` | Hammadde kartı | `type` (LEVHA/BANT/AKSESUAR/AMBALAJ), `unit`, `color`, `thickness`, `min_stock`, `stock_qty` |
| `material_lots` | İrsaliye/lot bazlı giriş | `lot_no`, `waybill_no`, `supplier`, `qty_in`, `qty_remaining` (FIFO tüketim) |
| `material_movements` | Hammadde hareket defteri (**değiştirilemez**) | `movement_type` (GIRIS/TUKETIM/SAYIM_DUZELTME), `qty` (±), `work_order_id`, `station_code`, `lot_id` |
| `products` | Ürün / model / varyant | `sku`, `model`, `category`, `color`, `variant`, `dimensions`, `package_count` (koli/set), `barcode` |
| `product_routes` | Ürünün uğradığı istasyonlar (rota) | `station_code`, `seq` — ör. raf CNC'ye uğramaz |
| `bom_items` | Reçete (BOM) | `material_id`, `station_code` (tüketildiği istasyon), `qty_per_unit` |
| `work_orders` | İş emri | `wo_no` (IE-2026-000001), `qty`, `priority` (1 Acil…4 Düşük), `due_date`, `status`, `source` (MANUEL/MUTABAKAT) |
| `work_order_steps` | İş emrinin istasyon adımları | `seq`, `qty_done`, `qty_scrap`, `status` (BEKLIYOR/DEVAM/TAMAMLANDI), `started_at`, `finished_at` |
| `station_logs` | İstasyon hareket logu (**değiştirilemez**) | `action` (BASLAT/TAMAMLA/FIRE/DURUM/IPTAL), `qty`, `reason` (fire nedeni), `user_id` |
| `locations` | Mamul depo raf/adres | `code` (A-01-02 = Blok-Koridor-Raf), `zone` |
| `fg_units` | **Her bitmiş ürün seti tek kayıt**, benzersiz barkod | `barcode` (MM2026000001), `status` (PAKETLENDI/DEPODA/SEVK_EDILDI), `location_code`, `shipment_id` |
| `shipments` | Sevk emri / kargo çıkışı | `ship_no`, `status` (EMIR/CIKIS_YAPILDI/IPTAL), `customer_name`, `recipient_type` (MUSTERI/BAYI), `carrier`, `tracking_no`, `vehicle_plate`, `waybill_no`, `order_no`, `shipped_at`, `shipped_by` |
| `shipment_lines` | Sevkiyat ürün satırları | `product_id`, `qty` |
| `reconciliations` | Günlük Excel mutabakat başlığı | `rec_no`, `file_name`, `target_date`, sayaçlar, `warnings_json`, `column_map_json` |
| `reconciliation_lines` | Satır bazında sonuç | `requested_qty`, `stock_free_before`, `allocated_qty`, `missing_qty`, `pipeline_covered`, `uncovered_qty`, `status` (HAZIR/KISMI/YOK/TANIMSIZ), `pipeline_json` |
| `audit_log` | Denetim izi (**değiştirilemez + hash zinciri**) | `ts`, `username`, `action`, `entity`, `entity_id`, `details`, `prev_hash`, `hash` |

Değiştirilemezlik: `audit_log`, `station_logs`, `material_movements` tablolarında `BEFORE UPDATE/DELETE` tetikleyicileri
`RAISE(ABORT)` ile engeller. Ayrıca her denetim kaydı bir öncekinin SHA-256 özetini taşır; **Denetim İzi → Bütünlük Doğrula**
dosyanın dışarıdan oynanıp oynanmadığını tespit eder.

### 1.3 Durum Akışları

```
İş emri:      PLANLANDI ──(ilk istasyonda Başlat)──> URETIMDE ──(tüm adımlar kapandı)──> TAMAMLANDI
                  └────────────────────(Planlama: iptal + neden)──────────────> IPTAL
İstasyon adımı: BEKLIYOR ──Başlat──> DEVAM ──(önceki adım kapalı ve bekleyen=0)──> TAMAMLANDI
Mamul (fg_unit): PAKETLENDI ──(Depo kabul: raf adresi)──> DEPODA ──(Kargo çıkışı)──> SEVK_EDILDI
Sevkiyat:     EMIR (stok ayrılır) ──(Kargo çıkışını onayla: stok düşer)──> CIKIS_YAPILDI
                └──(iptal + neden)──> IPTAL
İstasyon:     AKTIF ⇄ ARIZA / BAKIM / DURDU (açıklama zorunlu; AKTIF değilken iş başlatılamaz)
```

---

## 2. Uçtan Uca Süreç ve Excel Eşleştirme Mantığı

### 2.1 Süreç

1. **Hammadde girişi** (Depo): Malzeme seçilir; irsaliye no, lot no, tedarikçi, miktar zorunlu. Aynı malzemede aynı lot no ikinci kez girilemez. Sayım farkı "Sayım" ile FIFO lotlara yansıtılır.
2. **İş emri** (Planlama): Ürün + adet + öncelik + termin. Ürünün rotasına göre istasyon adımları otomatik açılır.
   Mutabakat ekranından tek tıkla, karşılanmayan eksikler için **Acil** iş emirleri de açılabilir.
3. **İstasyonlar** (Operatör): Barkod okutma alanına iş emri no okutulur → iş başlatılır → *sağlam* ve *fire* adetleri bildirilir.
4. **Paketleme**: Sağlam her adet için benzersiz mamul barkodu (`MM2026…`) üretilir, koli etiketleri (`KOLİ 1/3` …) yazdırılır.
5. **Mamul Depo kabul**: Barkodlar okutulup raf adresi seçilir → ürün `DEPODA` olur ve stokta görünür.
6. **Sevkiyat**: Sevk emri (stok ayırır) → **Kargo çıkışını onayla** (müşteri/bayi, kargo firması, takip no, plaka, irsaliye, sipariş no, tarih-saat, çıkışı yapan) → barkodlar `SEVK_EDILDI`, stok anında düşer. Geçmiş; müşteri, sipariş, irsaliye, takip no, ürün kodu veya **tekil barkod** ile sorgulanır.

### 2.2 İstasyon Geçiş Kuralları (adet bazlı, kısmi parti destekli)

| Kural | Açıklama |
|---|---|
| Girdi | İlk istasyon: iş emri adedi. Sonrakiler: **önceki istasyonun sağlam çıktısı** |
| Bekleyen | `girdi − (sağlam + fire)`; operatör yalnız bekleyen kadar bildirebilir |
| Sıra | Önceki istasyondan parça gelmeden sonraki istasyon **başlatılamaz** ("Önceki istasyondan gelen parça yok" uyarısı) |
| Başlat zorunlu | Başlatılmamış işe tamamlama bildirilemez |
| Fire | Fire adedi > 0 ise fire nedeni zorunlu; fire edilen parça sonraki istasyona geçmez |
| Kısmi akış | 10'luk iş emrinin 6'sı bantlamada bitince CNC 6 adetle başlayabilir |
| Adım kapanışı | Önceki adım kapanmış ve bekleyen = 0 ise adım TAMAMLANDI; tüm adımlar kapanınca iş emri TAMAMLANDI |
| Hammadde | Bildirilen (sağlam+fire) adet × reçete miktarı, o istasyonun malzemelerinden **FIFO lot** sırasıyla düşülür. Stok yetersizse işlem **reddedilir** ve eksik malzemeler listelenir |
| Yetki | Operatör yalnız kendi istasyonunda işlem yapar; istasyon AKTIF değilse iş başlatılamaz |

### 2.3 Günlük Excel Mutabakat Algoritması

```
GİRDİ: dosya (.xlsx/.xls/.csv), sevk tarihi
1. OKU      → ilk sayfa; CSV'de ; , TAB ayırıcı ve UTF-8/Windows-1254 kodlama otomatik
2. BAŞLIK   → ilk 15 satırda "Ürün Kodu" ve "Adet" eş anlamlılarını içeren satır aranır
              (Türkçe karakter/büyük-küçük harf/boşluk duyarsız; ör. "STOK KODU", "Çıkış Adedi")
              Bulunamazsa → 422: hangi kolonun eksik olduğu + dosyada okunan başlıklar + kabul edilen örnekler
3. DOĞRULA  → boş satır ve "Toplam" satırları yok sayılır; kodu boş / adedi boş / sayısal değil /
              ≤0 / ondalıklı satırlar ATLANIR ve "Uyarılar" listesine satır numarasıyla eklenir
4. EŞLE     → SKU (harf duyarsız) → ürün barkodu (EAN) → biçim farkı (DL LARA 2K = DL-LARA-2K) →
              benzersiz ürün adı. Eşleşmezse TANIMSIZ
5. STOK     → serbest stok(ürün) = DEPODA adet − açık sevk emirlerinde ayrılmış adet
6. DAĞIT    → satırlar DOSYA SIRASIYLA işlenir (sıra = öncelik); aynı SKU birden çok satırda ise
              kalan stok sırayla tüketilir:
                 ayrılan = min(talep, kalan serbest stok)
                 HAZIR  : ayrılan = talep       (Depoda Hazır)
                 KISMI  : 0 < ayrılan < talep   (mevcut + eksik adet gösterilir)
                 YOK    : ayrılan = 0           (Depoda Yok)
7. ÜRETİM   → eksik = talep − ayrılan, ürünün açık iş emirlerindeki adetlerle karşılanır.
              Depoya en yakın aşamadan başlanır:
              Paketlendi-depo girişi bekliyor → Paketleme → Lazer/CNC → Bantlama → Ebatlama → Planlandı
              Karşılanamayan kısım = "Üretim emri yok" (uncovered) → Üretim Öncelik Listesi'ne düşer
8. KAYDET   → mutabakat + satırlar + uyarılar veritabanına, denetim izine yazılır
ÇIKTI: Depoda Hazır / Kısmi Stok / Depoda Olmayan-Eksik (+ hangi istasyonda) / Üretim Öncelik / Uyarılar
```

**Örnek** (örnek veride): `DL-LARA-3K-CVZ` talep 6, serbest stok 3 → **KISMI** (3 hazır, 3 eksik);
eksiğin 2'si *Paketleme*'de, 1'i *Lazer/CNC*'de. `DL-LARA-2K-BYZ` iki satırda (4 + 8), serbest stok 10 → ilk satır HAZIR,
ikinci satır KISMI (6/8) ve 2 adet **iş emri yok** → öncelik listesinin 1. sırası.

**Tek tık işlemler**
- **Hazır olanlardan sevk emri oluştur**: HAZIR (+ isteğe bağlı KISMI'nin hazır kısmı) satırlar *Müşteri + Sipariş No + Kargo* bazında gruplanıp sevk emri olur; stok ayrılır. Aynı mutabakattan ikinci kez oluşturulamaz (önce iptal gerekir).
- **Eksikler için acil iş emri aç**: Yalnızca mevcut iş emirleriyle karşılanmayan adetler için ürün bazında *Acil* iş emri açılır (mükerrer üretim engellenir).
- **Dışa aktarım**: Excel (Özet, Depoda Hazır, Kısmi Stok, Eksikler, Üretim Öncelik, Tüm Satırlar renkli, Uyarılar sayfaları), PDF (A4 yatay, Türkçe karakterli, renk kodlu) ve ayrı Üretim Öncelik Listesi (.xlsx).

### 2.5 İş Emri Talep ve Onay Akışı

Personel kendi bölümü için iş emri **talebi** açar; talep **Yönetici onayına** kadar istasyonlarda görünmez.

```
Operatör / Depo / Planlama ──(Yeni İş Emri Talebi: ürün, adet, öncelik, termin, gerekçe)──> ONAY_BEKLIYOR
Yönetici ──Onayla (adet/öncelik/termin düzeltilebilir)──> ONAYLANDI → iş emri oluşur, ilk istasyon kuyruğuna düşer
         └─Reddet (gerekçe zorunlu)──> REDDEDILDI          Talep eden ──Geri Çek──> IPTAL
```

- **Operatör** yalnızca rotasında kendi istasyonu bulunan ürünler için talep açabilir (ör. CNC operatörü, CNC'ye uğramayan raf için talep açamaz). İstasyon ekranındaki **📝 İş Emri Talebi** butonu veya *İş Emri Talepleri* menüsü kullanılır.
- Personel yalnızca **kendi taleplerini** ve sonuçlarını (onaylayan, oluşan iş emri no, red gerekçesi) görür; Yönetici/Planlama tümünü görür.
- Yönetici menüsünde ve panelde **onay bekleyen talep sayısı** gösterilir. Onaylanan iş emrinin notunda talep no, bölüm, talep eden ve gerekçe yer alır.
- Tüm adımlar denetim izine yazılır (`TALEP_OLUSTUR`, `TALEP_ONAYLA`, `TALEP_REDDET`, `TALEP_GERI_CEK`). Tablo: `work_order_requests`.

### 2.6 Personel, Makine Başındakiler ve Devamsızlık Takibi

Menüde **Personel** bölümü (Yönetici ve Planlama):

- **Personel Listesi** — her bölüm/birim için personel (ad soyad, sicil no, görev, telefon, işe giriş, başında çalıştığı makine).
  Bölümler: üretim istasyonları (Ebatlama, Kenar Bantlama, CNC, Paketleme) + Depo & Sevkiyat, Üretim Planlama, İdari / Yönetim.
  Yönetici **+ Yeni Bölüm** ile birim ekleyebilir (ör. Montaj). İşten ayrılan personel silinmez, *Ayrıldı* yapılır (geçmiş kayıtlar korunur).
- **Makine Başındakiler** — her makinenin kartında başında çalışan kişiler ve seçilen günkü devam durumları.
  Başındaki herkes izinli/raporlu/gelmedi ise kart **"Makine başı boş"** uyarısı verir. *Düzenle / Personel Ata* ile kişiler topluca atanır
  (bir kişi tek makineye atanır; bir makinede birden çok kişi olabilir). İlk kurulumda her istasyona birer makine açılır (EBT-01, BNT-01, CNC-01, PKT-01);
  adları değiştirilebilir, yenileri eklenebilir. İstasyon ekranının üstünde de o istasyonun makineleri ve başındakiler görünür.
- **Devamsızlık Takibi**
  - *Günlük Yoklama*: gün ve birim seçilir, her kişi için **Geldi / Geç geldi / Yarım gün / İzinli / Raporlu / Gelmedi** işaretlenir, not yazılabilir.
    "Boş olanları Geldi yap" ile hızlı yoklama; seçili duruma tekrar tıklamak işareti kaldırır. Gün başına kişi başı tek kayıt tutulur (yeniden kaydetmek günceller).
  - *Devamsızlık Özeti*: tarih aralığı ve birim bazında kişi başı gün sayıları; **Devamsız gün = İzinli + Raporlu + Gelmedi**.
    İsme tıklayınca kişinin günlük geçmişi açılır (Personel Listesi → *Devam Geçmişi* ile de).
- Tablolar: `departments`, `machines`, `personnel`, `attendance`. Mevcut veritabanlarına uygulama açılışında otomatik eklenir, eski veriler değişmez.
  Denetim izi: `PERSONEL_OLUSTUR`, `PERSONEL_GUNCELLE`, `MAKINE_OLUSTUR`, `MAKINE_GUNCELLE`, `BOLUM_OLUSTUR`, `DEVAMSIZLIK_KAYDET`.

### 2.4 Hata Yönetimi ve Doğrulamalar

| Durum | Sistem davranışı |
|---|---|
| Yetersiz mamul stokla sevk emri / çıkış | 409 — ürün bazında "talep X, serbest stok Y (depoda Z, ayrılmış W)" |
| Yetersiz hammaddeyle istasyon bildirimi | 409 — işlem kaydedilmez, eksik malzemeler listelenir |
| Excel'de zorunlu kolon yok | 422 — eksik kolon + okunan başlıklar + kabul edilen başlık örnekleri |
| Hatalı satır (boş kod/adet, "iki", -3, 2,5) | Satır atlanır, Uyarılar sekmesinde Excel satır numarasıyla |
| Desteklenmeyen dosya / >10 MB / >5000 satır / bozuk dosya | Anlaşılır Türkçe mesaj |
| Depoda olmayan / başka ürüne ait barkod okutma | Barkod bazında hata listesi; işlem bütünüyle reddedilir |
| Çift tıklama | Butonlar işlem süresince kilitlenir; tüm işlemler transaction içinde |
| 5 hatalı giriş | Kullanıcı/IP için 5 dakika kilit |

---

## 3. Uygulama (bu depo)

```
mobilya-mes/
├─ src/
│  ├─ server.js            REST API, kimlik doğrulama, rol yetkileri, hata yönetimi
│  ├─ db.js                Şema, indeksler, değiştirilemezlik tetikleyicileri, numaratör
│  ├─ audit.js             Hash zincirli denetim izi + doğrulama
│  ├─ auth.js / errors.js  Şifre özeti (scrypt) / Türkçe doğrulama yardımcıları
│  ├─ seed.js              Örnek veri + ornek/ Excel dosyaları
│  └─ services/            production, warehouse, excel, reconcile, reports, personnel
├─ public/                 index.html, app.js, style.css (SPA)
├─ assets/fonts/           DejaVu Sans (PDF'te Türkçe karakter; lisans dosyası ekli)
├─ ornek/                  ornek_gunluk_sevk_listesi.xlsx / .csv, hatali_kolon_ornegi.xlsx
├─ test/api.test.js        Uçtan uca testler
└─ data/mes.db             Veritabanı (çalışınca oluşur)
```

**Örnek veriler**: 10 ürün (Lara gardırop 2/3 kapaklı, Nova çalışma masası 120/140, Elit konsol 100/120, Moda TV ünitesi 160/180,
Ada şifonyer, Kare duvar rafı – CNC'siz rota), 18 hammadde (MDFlam/Suntalam/HDF levha, PVC/ABS bant, kavela, menteşe, minifiks, ray, kulp, masa ayağı, koli, strafor),
iki lotlu irsaliyeli girişler, 25 depo adresi, depoda ~70 mamul, farklı istasyonlarda bekleyen 6 iş emri, geçmiş 5 sevkiyat, 1 açık sevk emri
ve minimum stok altına düşmüş bir hammadde (panel uyarısı).

### Başlıca API uçları

| Yöntem | Uç | Açıklama |
|---|---|---|
| POST | `/api/auth/login` | Giriş → token |
| GET | `/api/dashboard` | KPI, istasyon yükü/darboğaz, 7 günlük trend, kritik eksik & hammadde |
| GET/POST | `/api/work-orders`, `/api/work-orders/:id/cancel` | İş emirleri |
| GET | `/api/stations/:code/queue` | İstasyon kuyruğu (işlenebilir + yaklaşan) |
| POST | `/api/steps/:id/start`, `/api/steps/:id/complete` | Başlat / tamamla + fire |
| POST | `/api/stations/:code/status` | İstasyon durumu (arıza/bakım) |
| GET/POST | `/api/materials`, `/:id/receive`, `/:id/adjust`, `/:id/history` | Hammadde |
| GET/POST | `/api/products` | Ürün, rota, reçete |
| GET | `/api/stock`, `/api/units` | Mamul stok, barkod sorgu |
| POST | `/api/stock-in`, `/api/units/move` | Depo kabul, adres değiştirme |
| GET/POST | `/api/shipments`, `/:id/confirm`, `/:id/cancel` | Sevk emri, kargo çıkışı |
| POST | `/api/reconciliations` (multipart `file`, `target_date`) | Excel mutabakatı |
| POST | `/api/reconciliations/:id/shipments`, `/:id/work-orders` | Tek tık sevk emri / iş emri |
| GET | `/api/reconciliations/:id/export.xlsx`, `export.pdf`, `priority.xlsx` | Raporlar |
| GET | `/api/templates/sevk-listesi.xlsx`, `/api/export/shipments.xlsx`, `/api/export/stock.xlsx` | Şablon ve dışa aktarımlar |
| GET | `/api/audit`, `/api/audit/verify` | Denetim izi ve bütünlük doğrulaması |
| GET/POST | `/api/departments` | Bölümler / birimler |
| GET/POST/PUT | `/api/machines` (`?department=&date=`) | Makineler + başındaki personel ve günlük durumları |
| GET/POST/PUT | `/api/personnel`, `/api/personnel/:id/attendance` | Personel listesi, kişinin devam geçmişi |
| GET/POST | `/api/attendance?date=&department=` | Günlük yoklama (toplu kayıt: `{date, entries:[{personnel_id,status,note}]}`) |
| GET | `/api/attendance/summary?from=&to=&department=` | Tarih aralığı devamsızlık özeti |

### Rol yetkileri

| Ekran / işlem | Yönetici | Planlama | Operatör | Depo |
|---|:-:|:-:|:-:|:-:|
| Panel | ✔ | ✔ | – | ✔ |
| İş emri aç/iptal, ürün & reçete tanımı | ✔ | ✔ | – | – |
| İstasyon ekranı | tümü | tümü | yalnız kendi | – |
| Hammadde girişi / sayım | ✔ | ✔ | – | ✔ |
| Depo kabul, kargo çıkışı onayı | ✔ | kabul | – | ✔ |
| Excel mutabakatı, sevk emri | ✔ | ✔ | – | ✔ |
| Mutabakattan iş emri | ✔ | ✔ | – | – |
| Denetim izi | ✔ (+doğrulama) | ✔ | – | – |
| Personel, makine ataması, devamsızlık | ✔ | ✔ | makine başındakileri görür | – |
| Kullanıcı yönetimi | ✔ | – | – | – |

---

## 4. Örnek Excel Şablonu ve Kullanım Rehberi

### 4.1 Şablon (Mutabakat ekranı → "Şablonu İndir")

| Ürün Kodu | Model / Varyant | Adet | Müşteri / Bayi | Sipariş No | Kargo Firması |
|---|---|---:|---|---|---|
| DL-LARA-2K-BYZ | Lara 2 Kapaklı Gardırop Beyaz | 4 | Yıldız Mobilya Bayi - Ankara | SP-24101 | Horoz Lojistik |
| MS-NOVA-120-SNM | Nova Çalışma Masası 120 cm Sonoma | 6 | Yıldız Mobilya Bayi - Ankara | SP-24101 | Horoz Lojistik |
| KN-ELIT-100-BYZ | Elit Konsol 100 cm Beyaz | 2 | Online Sipariş - Elif D. | SP-24102 | Yurtiçi Kargo |
| TV-MODA-160-BYZ | Moda TV Ünitesi 160 cm Beyaz | 4 | Ege Home - İzmir | SP-24105 | Aras Kargo |

| Kolon | Zorunlu | Kabul edilen başlıklar |
|---|:-:|---|
| Ürün Kodu | **Evet** | Ürün Kodu, SKU, Stok Kodu, Kod, Malzeme Kodu, Barkod |
| Adet | **Evet** | Adet, Miktar, Çıkış Adedi, Sevk Adedi, Talep Adedi, Sipariş Adedi |
| Model / Varyant | Hayır | Model, Ürün Adı, Varyant, Stok Adı (kod bulunamazsa adla eşleştirme) |
| Müşteri / Bayi | Hayır | Müşteri, Bayi, Alıcı, Cari, Ünvan |
| Sipariş No | Hayır | Sipariş No, Sipariş |
| Kargo Firması | Hayır | Kargo, Kargo Firması, Nakliye |

Kurallar: Başlık satırı ilk 15 satırda olabilir (üstte başlık/tarih satırı serbest). Kolon sırası önemsizdir. Boş ve "Toplam" satırları yok sayılır.
**Satır sırası öncelik sırasıdır** — stok yetmezse üstteki satırlar önce karşılanır. ERP'den alınan `;` ayrımlı CSV (Türkçe Excel) doğrudan yüklenebilir.
Hazır örnekler: `ornek/ornek_gunluk_sevk_listesi.xlsx` (hazır/kısmi/yok/tanımsız ve hatalı satır içerir), `ornek/ornek_gunluk_sevk_listesi.csv`, `ornek/hatali_kolon_ornegi.xlsx`.

### 4.2 Kısa Kullanım Rehberi

**Depo & Sevkiyat sorumlusu — günlük rutin**
1. *Günlük Excel Mutabakatı* → dosyayı sürükleyin → sevk tarihini seçin → **Karşılaştır**.
2. Sekmeler: **1. Depoda Hazır**, **2. Kısmi Stok** (mevcut + eksik + eksik nerede), **3. Depoda Olmayan/Eksik** (hangi istasyonda), **Üretim Öncelik**, **Uyarılar**.
3. **Hazır Olanlardan Sevk Emri Oluştur** → *Kargo / Sevkiyat → Açık Sevk Emirleri* → emri açın → takip no/plaka/irsaliye girin, isterseniz barkodları okutun → **Kargo Çıkışını Onayla**. Stok anında düşer; sevk föyü "Yazdır" ile basılır.
4. Raporu **Excel** veya **PDF** indirip planlama/yönetimle paylaşın.
5. Paketlemeden gelen ürünler: *Mamul Depo → Depo Girişi* → raf adresi seçin → barkodları okutun → **Depoya Al**.
6. Plansız/acil çıkış: *Kargo / Sevkiyat → Hızlı Kargo Çıkışı* (form + barkod okutma, tek adımda çıkış).

**Planlama**
- *Mutabakat* ekranında **Eksikler İçin Acil İş Emri Aç** veya *İş Emirleri → Yeni İş Emri*.
- *Panel*: istasyon yükü (bekleyen adet / vardiya kapasitesi) en yüksek olan **DARBOĞAZ** olarak işaretlenir; termini geçen iş emirleri, kritik eksikler ve minimum altı hammadde aynı ekrandadır.
- *Ürünler & Reçeteler*: yeni ürün, istasyon rotası (CNC'siz vb.) ve birim reçete tanımı.

**İstasyon operatörü** (tablet/dokunmatik uyumlu)
1. Giriş yapınca doğrudan kendi istasyonu açılır. İşler öncelik ve termine göre sıralıdır (kırmızı = Acil).
2. İş emri barkodunu okutun (veya kartta **▶ Başlat**). Bant istasyonunda kart üzerinde kullanılacak **bant rengi/kalınlığı** görünür.
3. **✔ Tamamla / Fire Bildir** → sağlam ve fire adedini girin (fire nedeni seçin) → Kaydet. Parçalar otomatik sonraki istasyona geçer.
4. Paketlemede kayıt sonrası **koli etiketleri** açılır (her set için `KOLİ 1/N … N/N`, Code128 barkod) → Yazdır.
5. Makine arızası/bakımda **⚙ İstasyon Durumu** → Arıza/Bakım + açıklama (panelde anında görünür).

**Yönetici**
- *Kullanıcılar*: kullanıcı ekleme, şifre sıfırlama, pasife alma (oturumları anında kapatır).
- *Denetim İzi*: kim, neyi, ne zaman, hangi miktarda yaptı — filtrelenebilir; **Bütünlük Doğrula** ile hash zinciri kontrolü.

### 4.3 Canlıya Alma Notları
- `admin` dahil tüm örnek şifreleri ilk girişte değiştirin (**Şifre Değiştir**), ya da `npm run seed` yerine boş veritabanıyla başlayıp kullanıcıları tanımlayın.
- Sunucuyu HTTPS arkasında (ör. nginx/IIS ters vekil) yayınlayın; `data/mes.db` dosyasını günlük yedekleyin (WAL modunda `sqlite3 data/mes.db ".backup yedek.db"`).
- Barkod okuyucular klavye (HID) modunda çalışmalı ve okuma sonunda **Enter** göndermelidir.
- `.xls` (eski Excel 97-2003) okuma için kullanılan `xlsx@0.18.5` paketinin npm sürümünde bilinen güvenlik açıkları vardır; dosyalar yalnızca giriş yapmış personel tarafından yüklendiği için risk sınırlıdır, yine de mümkünse **.xlsx/.csv** kullanın. `.xlsx` okuma ExcelJS ile yapılır.
