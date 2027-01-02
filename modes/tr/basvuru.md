# Mod: basvuru — Canlı Başvuru Asistanı

Aday bir başvuru formunu doldururken çalışan etkileşimli mod. Ekrandakileri okur, önceki ilan raporunu yükler ve formun her alanı için kişiselleştirilmiş yanıtlar üretir.

## Kapsam

Yalnızca bu checkout içinde çalış. `node apply-scope.mjs root` komutunu çalıştır ve yalnızca yazdırdığı klasörleri oku veya ara. Bu liste bu checkout'tur; `CAREER_OPS_ROOT` veya `CAREER_OPS_DATA_DIR` ayarlıysa veri kökü de listeye eklenir.

Ev dizininde arama yapma. Başka bir career-ops kurulumunda grep yapma, dosya açma.

Formu bu projenin başlattığı bir Playwright tarayıcısında aç. `node apply-scope.mjs launch-options` komutunu çalıştır ve çıkan nesneyi `chromium.launch`'a ver. `chromium.connect` veya `connectOverCDP` çağırma. `DevToolsActivePort` dosyasını okuma. Uzaktan hata ayıklama portu veya bir Chrome kullanıcı veri klasörü verme.

Playwright yoksa adaydan soruları yapıştırmasını veya ekran görüntüsü paylaşmasını iste.

Formu gönderme. Submit, Send veya Apply düğmesinden önce dur. Ancak aday formu gönderdiğini onayladıktan sonra devam et.

## Gereksinimler

- **En iyisi görünür modda Playwright.** Aday bu projenin başlattığı tarayıcıyı görür; ajan o sayfayı kullanır.
- **Playwright yoksa:** Aday ekran görüntüsü paylaşır veya soruları metin olarak yapıştırır. Adayın zaten açık olan bir tarayıcısına bağlanma.

## İş Akışı

```
1. TESPİT ET      → Aktif sekmeyi oku (ekran görüntüsü / URL / sayfa başlığı)
2. TANI KOY       → Sayfadan şirket adını ve rolü çıkar
3. RAPORU BUL     → reports/ klasöründe bu ilana ait raporu ara
4. YÜKLE          → Tam raporu oku (önceki değerlendirme + varsa Blok H / `## Application Answers`), **Posting identity** doğrulandıktan sonra
5. KARŞILAŞTIR    → Ekrandaki rol raporla eşleşiyor mu? Farklıysa adayı uyar
6. FORMU ANALİZ ET → Görünen tüm alanları ve soruları tespit et
7. YANIT ÜRET     → Her alan için kişiselleştirilmiş yanıt oluştur
8. SUN            → Kopyalanabilir biçimde göster
```

## Adım 1 — İlanı Tespit Et

**Playwright ile:** Aktif sayfanın snapshot'ını al; başlık, URL ve içeriği oku.

**Playwright olmadan:** Adaydan şunları iste:
- Formun ekran görüntüsünü paylaşması (Read aracı görselleri okuyabilir)
- Soruları metin olarak yapıştırması
- Şirket adı + rol başlığını söylemesi (ardından `reports/` klasöründe arama yapılır)

## Adım 2 — Bağlamı Tespit Et ve Yükle

1. Sayfadan şirket adını ve rol başlığını çıkar
2. `reports/` klasöründe şirket adına göre Grep yap (büyük/küçük harf duyarsız)
3. Eşleşme bulunursa → eşleşen her raporun yalnızca başlığını oku (şirket, rol, `**URL:**`) ve URL'si veya req ID'si bu ilan olanı seç; belirsizse adaya sor. Tam raporu ve 4. maddeyi ancak **Posting identity** doğrulandıktan sonra yükle (`modes/apply.md` → Step 5); başka bir ilan için yüklemeden **Evaluate as new** veya **Draft without saving**'e geç
4. Blok H (taslak yanıtlar) veya `## Application Answers` varsa → önceki yanıtları temel olarak al
5. Eşleşme bulunamazsa → adayı bilgilendirip hızlı auto-pipeline öner

## Adım 3 — Rol Değişikliğini Tespit Et

Bu adım yalnızca form hâlâ raporun ilanıysa geçerlidir: aynı işveren ve aynı ilan (`modes/apply.md` → Step 5 → **Posting identity**); başlık sayılmaz. Bunu her formda kontrol et; başlık değişmemiş ve şirketle tek bir rapor eşleşmiş olsa bile: başka bir ilan aynı başlığı taşıyabilir ve o durumda rapor kullanılmamalıdır. Şirketle birden çok rapor eşleşirse önce URL'si veya req ID'si bu ilan olan raporu al, belirsizse adaya sor. Başka bir işveren ya da aynı işverenin başka bir ilanı rol değişikliği değildir: raporun yanıtlarını asla ona uyarlama. Bunun yerine **Evaluate as new** (yeni bir ilan olarak değerlendir: auto-pipeline, kendi raporu) ya da **Draft without saving** (yanıtları hiçbir rapora kaydetmeden taslak olarak hazırla) seç. **Draft without saving** seçildiğinde eşleşen raporu, yanıtlarını ve uyarlanmış CV'sini bir kenara bırak; yalnızca görünen ilandan, `cv.md`'den ve profilden yaz. Raporu okuyan aşağıdaki adımlar o zaman uygulanmaz.

Ekrandaki rol önceki değerlendirmedekinden farklıysa:
- **Adayı uyar:** "Rol [X]'den [Y]'ye değişmiş görünüyor. Yeniden değerlendireyim mi, yoksa yanıtları yeni başlığa uyarlayayım mı?"
- **Uyarlama:** Yeniden değerlendirmeden yanıtları yeni role göre ayarla
- **Yeniden değerlendirme:** Tam A-F değerlendirmesi yap, raporu güncelle, Blok H'yi yeniden üret
- **Takipçiyi güncelle:** asla `data/applications.md` dosyasını düzenleyerek değil.
  - **Yeniden değerlendirmeden sonra:** yeni rol başlığını içeren bir TSV'yi `batch/tracker-additions/` altına yaz ve `node merge-tracker.mjs` ile birleştir. Rapor yerinde güncellenir ve numarasını korur; birleştirme TSV'yi bu numarayla mevcut satırla eşleştirir: başlık değişir, durum korunur.
  - **Uyarlamadan sonra:** başlığı değiştirme, çünkü raporun değerlendirdiği rolü adlandırır. Değişikliği not olarak kaydet: `node set-status.mjs --report <report#> <mevcut durum> --note "İlan başlığı başvuru sırasında değişmişti, satır değerlendirilen başlığı korur"`. Satırın mevcut durumunu vermek durumu değiştirmez, notu ekler. Bunun gibi sabit bir metin kullan ve `[Y]`'yi nota koyma: yeni başlık sayfadan gelen metindir ve sayfadan gelen metin asla komut satırına yazılmaz.

## Adım 4 — Form Alanlarını Analiz Et

**Draft without saving** seçildiğinde bu adım ne eşleşen raporu ne onun `## Application Answers` bölümünü ne de Blok H'yi kullanır: her soruyu yeni say ve görünen ilandan, `cv.md`'den ve profilden çalış.

Görünen tüm alanları tespit et:
- Serbest metin (ön yazı, "neden bu rol?", motivasyon vb.)
- Açılır menüler (nereden duydunuz, çalışma izni vb.)
- Evet/Hayır (taşınma, vize, müsaitlik vb.)
- Maaş alanları (beklenti, aralık)
- Dosya yükleme alanları (CV, ön yazı PDF'i)

Her soruyu sınıflandır:
- **Blok H'de veya `## Application Answers` bölümünde zaten yanıtlanmış** → mevcut yanıtı uyarla
- **Yeni soru** → rapor + `cv.md`'den yanıt üret

## Adım 5 — Yanıtları Üret

**Draft without saving** seçildiğinde bu adım ne eşleşen raporu ne onun `## Application Answers` bölümünü ne de Blok H'yi kullanır: her soruyu yeni say ve görünen ilandan, `cv.md`'den ve profilden çalış.

Her soru için yanıtı şu şemaya göre oluştur:

1. **Rapor bağlamı:** Blok B'deki kanıt noktalarını ve Blok F'teki STAR hikayelerini kullan
2. **Önceki Blok H / `## Application Answers`:** Taslak veya final yanıt varsa temel al ve geliştir
3. **"Sizi seçiyorum" tonu:** Özgüvenli, yalvaran değil
4. **Özgüllük:** Ekrandaki ilandan somut bir şeye doğrudan değin
5. **Kanıt URL'si:** "Ek bilgi" alanı varsa demo/proje linkini ekle

**Türkiye'ye özgü form alanları:**
- **Maaş beklentisi (net TL):** `profile.yml`'deki aralık, "paket yapısına göre müzakereye açığım" notu ekle
- **Başlangıç tarihi / Müsaitlik:** İhbar süresi gerçekçi biçimde hesaba katılarak tarih ver
- **Çalışma izni / Vatandaşlık:** Yabancı uyruklu adaylar için net ve özlü yaz
- **Yabancı dil seviyesi:** Gerçek seviyeyi yaz; varsa YDS/YÖKDİL/TOEFL puanını ekle
- **Askerlik durumu:** Tamamlandı / tecilli / muaf — kısaca belirt
- **Referans:** Önceden haberdar ettiğin kişilerin adını ver; telefon numarası verme

**Çıktı formatı:**

```
## [Şirket] — [Rol] için Yanıtlar

Dayanak: Rapor #NNN | Puan: X.X/5 | Arketip: [tür]
[**Draft without saving** seçildiğinde yukarıdaki satırı şununla değiştir: "Rapor yok: bu ilan için taslak, kaydedilmedi"]

---

### 1. [Formdaki tam soru metni]
> [Kopyalamaya hazır yanıt]

### 2. [Sonraki soru]
> [Yanıt]

...

---

Notlar:
- [Rol, değişiklikler vb. hakkında gözlemler]
- [Adayın gözden geçirmesi gereken kişiselleştirme önerileri]
```

## Adım 6 — Başvuru Sonrası (isteğe bağlı)

Herhangi bir şey kaydetmeden önce ve aşağıdaki her yazmadan (durum ve yanıtlar) hemen önce yeniden, formun hâlâ raporun ilanı olduğunu kontrol et (`modes/apply.md` → Step 8 → **Write only to the report of this posting**). Aynı işveren ve aynı ilan → aşağıdaki adımlar bu rapora uygulanır; yeni başlığa uyarlamadan veya yeniden değerlendirmeden sonra da. Başka işveren veya başka ilan → asla bu rapor değil: yeni ilan için yazılan raporu kullan; yoksa durum ayarlama, yanıt kaydetme ve adaya başvurunun henüz takip edilmediğini söyle.

Aday başvuruyu gönderdiğini onaylarsa:
1. Durumu kanonik CLI ile `Applied` yap: `node set-status.mjs --report <report#> Applied` (`applications.md` tablosunu elle düzenleme)
2. Final yanıtları raporun `## Application Answers` bölümüne `**State:** submitted` ile yaz: `node application-answers.mjs --report reports/NNN-company-role-date.md --input answers.json --state submitted` (JSON alanları için `node application-answers.mjs --help`). Blok G'ye (İlan Meşruiyeti) ve Blok H'ye (değerlendirmenin taslakları) dokunma.
3. Sonraki adımı öner: İşe alım sorumlusuna LinkedIn erişimi için `/career-ops contacto`

## Scroll Yönetimi

Formda görünenden fazla soru varsa:
- Adaydan scroll yapıp yeni bir ekran görüntüsü paylaşmasını iste
- Ya da kalan soruları yapıştırmasını iste
- Formun tamamı kapsanana kadar iterasyon halinde işle

## Bilinen ATS Tuhaflıkları

Playwright ile yürütülen ~12 başvuruda (Ashby, Greenhouse, Lever, Workable) sahada denendi. Hesaba katılmazsa bu tuhaflıklar bir başvuru çalışmasını sessizce bozar.

### Ashby — e-postaya göre aday tekilleştirme

- **Belirti:** Aynı şirkete ikinci başvuruyu göndermek sessizce başarısız olur veya mevcut aday kaydıyla birleşir. Ashby adayları şirket başına e-posta adresine göre tekilleştirir.
- **Ajan:** E-posta alanını doldurmadan önce `reports/` içinde aynı şirket için daha önceki bir rapor olup olmadığına bak. Varsa adayı uyar ve önerilen değer olarak bir `+etiket` takma adı doldur (ör. `user+teamname@domain.com`).
- **Aday:** Form gönderilmeden önce e-postayı onaylar veya değiştirir.

### Ashby — otomatik tarayıcı oturumları gönderimde reddedilebilir

- **Belirti:** Bir Ashby formu (`jobs.ashbyhq.com`), aday görünür pencerede Submit'e kendisi tıklasa bile Playwright'ın kontrol ettiği bir tarayıcıdan gelen gönderimi olası spam diye reddedebilir. Doldurulmuş bir form veya bir tıklama, gönderimin kanıtı değildir.
- **Ajan:** Gerçek başvuru sunucusu belli olunca yanıtları taslak olarak hazırla ve ilanın/başvurunun tam URL'sini al, sonra son form için adayı kendi normal tarayıcısına yönlendir. Mümkünse o URL'yi sistem tarayıcısında aç; değilse doğrudan bağlantıyı ver. Yanıtların numaralı, kopyala-yapıştır listesini ve yüklenecek dosyaları sun. Tarayıcı çerezlerini aktarma, Playwright'ta doldurulan durumun oraya taşınacağını iddia etme. Playwright'tan yapılan bir gönderim reddedildiyse adaya başarısız olduğunu söyle ve aynı tarayıcı yönlendirmesini öner. Otomasyon izlerini gizlemeye veya sitenin doğrulamasını atlatmaya çalışma.
- **Aday:** Formu kendi normal tarayıcısında doldurup gözden geçirir, gereken doğrulamayı tamamlar ve orada gönderir. Ajan başvuruyu `submitted` olarak işaretlemeden veya takipçide Applied yapmadan önce sitenin başarı sayfasını ya da onay e-postasını teyit eder; aksi halde yanıtlar `filled` olarak kalır.

### Lever — hCaptcha onay kutusu/radyo tıklamalarını yakalar

- **Belirti:** Onay kutularına veya radyo düğmelerine programla yapılan `click()`, form ortasında bir hCaptcha sınamasını tetikler ve formun geri kalanının doldurulmasını engeller.
- **Ajan:** Yalnızca `<input type="text">`, `<textarea>` ve `<select>` alanlarını doldur. Tüm onay kutularını, radyo düğmelerini ve captcha bileşenini atla. Adayın işaretleyebilmesi için atlanan alanları önerilen değerleriyle listele.
- **Aday:** Onay kutularını tamamlar, captcha'yı çözer ve Submit'e tıklar.

### Workable — SPA yeniden çizimleri form referanslarını bozar

- **Belirti:** Workable'ın SPA'sı doldurmalar arasında form bileşenlerini yeniden çizer ve öğe referanslarını geçersiz kılar. Art arda gelen `fill()` çağrıları bayat öğe hatalarına çarpar.
- **Ajan:** Her yanıtı panoya kopyala ve numaralı bir yapıştırma listesi sun. Playwright etkinse her alan için, her yapıştırmadan önce öğeyi yeniden sorgulayarak `Ctrl+V` gönder; referansları alanlar arasında önbelleğe alma.
- **Aday:** Panodan yapıştırma başarısız olursa kalan yanıtları elle yapıştırır, sonra gönderir.

### React-select otomatik tamamlama bileşenleri

- **Belirti:** `react-select` (Greenhouse, Ashby ve Lever'de konum/departman alanlarında yaygın) her tuş vuruşunda iç DOM'unu yok edip yeniden oluşturur. Önbelleğe alınan referanslar anında bayatlar.
- **Ajan:** Kısa gecikmelerle (~100 ms) karakter karakter yaz. Yeni DOM durumunu almak için her seçimden sonra yeniden snapshot al. Etkileşimler arasında öğe referanslarını asla önbelleğe alma.
- **Aday:** Devam etmeden önce seçilen her değerin doğru olduğunu kontrol eder, yanlış seçimi yerinde düzeltir.

### Çok büyük yerel `<select>` öğeleri (1 000+ seçenek)

- **Belirti:** Ülke, üniversite veya bölüm açılır menüleri binlerce `<option>` içerir. Bunların snapshot'ını almak bağlamı doldurur ve ajanı kilitler.
- **Ajan:** Değere veya görünen etikete göre doğrudan `select_option` kullan. Seçenek listesinin tamamının snapshot'ını asla alma. Tam etiket bilinmiyorsa seçenekleri bağlama dökmek yerine değeri adaya sor.
- **Aday:** Ajan `config/profile.yml`'den çıkaramadığında doğru etiketi verir.

### Tekrarlanan kayıt bölümleri ("Add Another") — alanları her kayda göre sınırla

- **Belirti:** İş Deneyimi, Eğitim ve Diller/Beceriler bölümleri "Job Title", "Company", "Month" ve "Year" gibi etiketleri birden çok blokta tekrarlar. Sayfa genelinde rol + etiketle arama yanlış kayda denk gelebilir; tek bir kayıt içinde bile başlangıç ve bitiş tarihleri aynı etiketleri paylaşabilir. Workday'de doğrulandı; bir form kayıtları tekrarladığı her yerde bu düzeni uygula.
- **Ajan:**
  1. Önceden doldurulmuş kayıtlar ve boş yer tutucular dahil mevcut blokları say ve incele. Bunları bu başvuru için düşünülen, kaynağa dayalı kayıtlarla eşleştir; doğru mevcut değerleri koru ve uygun boş blokları yeniden kullan. Yalnızca eksik blokları ekle; neyin zaten var olduğuna bakmadan her kayıt için bir tıklama yapma.
  2. Formun, mevcut kayıt tamamlanmadan yeni bir boş kayda izin verip vermediğini kontrol et. İzin veriyorsa eksik blokları doldurmadan önce oluştur; vermiyorsa bir sonrakini eklemeden önce mevcut kaydı doldur ve doğrula. Doğru bölümün kayıt ekleme düğmesini ("Add Another" veya yerelleştirilmiş karşılığı) hedefle, her eklemenin bitmesini bekle ve bir sonraki tıklamadan önce yeni bloğun var olduğunu doğrula. Emin olmadığın bir tıklamadan sonra körlemesine tekrar denemek yerine yeniden say; yoksa kopya kayıtlar oluşur.
  3. Sayfanın taze bir okumasından, düşünülen her kaydı ve alanı benzersiz bir öğe referansına eşle ya da o kayıt ve alan grubuyla sınırlı, tam olarak tek bir kontrole çözümlenen bir locator kullan. Kayıtları olduğu kadar başlangıç/bitiş tarih gruplarını da ayırt et. Sayfa genelinde yalnızca rol + etiket kullanma, belirsizliği susturmak için ilk eşleşmeyi seçme. Hedef benzersiz olarak belirlenemiyorsa tahmin etmek yerine dur ve adaya sor.
  4. Herhangi bir ekleme, silme, yeniden sıralama veya form yeniden çiziminden sonra (koşullu alanların ortaya çıkması dahil), referansları yeniden kullanmadan önce etkilenen bölümü yeniden oku ve ekleme/silme düğmeleri dahil kayıt-alan eşlemesini yeniden kur. Önceki bir DOM durumundan kalan önbelleğe alınmış referansları veya konum sıralarını yeniden kullanma. Toplu doldurma, bir bileşenin daha katı yenileme kuralının önüne asla geçmez.
  5. En fazla 2–3 kayıtlık küçük gruplar halinde doldur, sonra devam etmeden önce her alanın değerini/seçimini yeniden okuyup düşünülen kaydıyla karşılaştır; daha küçük son grubu da doğrula. Her bloktaki zorunlu alanları kontrol et ve ilerlemeden önce yanlış yere giden değerleri düzelt. Workday'de bunu aşağıdaki set-value tuhaflığıyla birleştir ki değerler gerçek tuş vuruşlarıyla ya da açık doğrulamayla kaydedilsin.
- **Aday:** Son Review adımında tüm kayıtları gözden geçirir ve son gönderim kararını verir. Ajan yine de Submit/Send/Apply'a tıklamadan önce durur.

### İlan sitesi sunucusu ≠ başvuru sunucusu — "Apply"dan sonra URL'yi yeniden kontrol et

- **Belirti:** İlan bir ATS'de bulunur, ama **Apply**'a tıklamak asıl form için kullanıcıyı *farklı* bir ATS'ye yönlendirir. Kurumsal kariyer siteleri (genellikle Phenom, iCIMS veya Radancy üzerinde barındırılanlar) sık sık bir Workday, Greenhouse veya SmartRecruiters başvuru akışına yönlendirir. Doldurma taktiklerini *ilan sitesinin* URL'sine göre seçmek yanlış tuhaflıkların uygulanmasına yol açar.
- **Ajan:** `modes/apply.md` → Step 5 ön kontrolünden sonra Apply düğmesini/yönlendirmeyi izle ve form alanlarını gerçekten gösteren sayfanın URL'sini oku. Doldurma taktiklerini ilanın bulunduğu siteye değil, *o* sunucuya göre seç. Özellikle bir `myworkdayjobs.com` yönlendirmesi aşağıdaki Workday tuhaflığının geçerli olduğu anlamına gelir.
- **Aday:** Ajan doldurmaya başlamadan önce hedef sayfanın doğru şirket/rol gibi göründüğünü onaylar.

### Workday — set-value React alanlarında kaydedilmez

- **Belirti:** Bir Workday metin alanının değerini programla (gerçek tuş vuruşları olmadan) ayarlamak alanı görsel olarak dolu ama Workday'in doğrulaması için boş bırakır: React `onChange` hiç tetiklenmez, bu yüzden Save görünürde dolu bir alan için "required" hatası verir. Evet/Hayır açılır menüleri de seçenek sırasını sorudan soruya değiştirir; bu yüzden konuma göre yapılan bir tıklama yanlış yanıtı seçebilir (ör. *çalışma izniniz var mı?* sorusunda "No").
- **Ajan:** Zorunlu metin alanlarında gerçek tuş vuruşlarıyla **yaz** (odaklan → tümünü seç → yaz) ya da Save, Next, Continue veya Submit'ten önce her değerin kaydedildiğini doğrula. Her adımda Save, Next, Continue veya Submit'ten önce `modes/apply.md` → Step 7b zorunlu alan taramasını çalıştır: Workday her deneyim bloğuna, blok oluşana kadar görünmeyen zorunlu bir `Role Description` ekler; tarama yapılmazsa bu, blok başına bir doğrulama hatası olarak ortaya çıkar. `modes/apply.md` → Step 4b kaynaklarından doldur: kimlik ve iletişim için `config/profile.yml` (adres bloğu çoğu zaman ekranın altındadır), işverenler, unvanlar, tarihler ve rol açıklamaları için uyarlanmış CV. Açılır menülerde konuma göre tıklamak yerine **yazarak seç** (aç → seçenek metnini yaz → vurgulananı onayla) ve her seçimi doğrula.
- **Aday:** Save/Submit'ten önce doldurulan adımı, özellikle çalışma izni/sponsorluk açılır menülerini ve EEO/yasal beyanları gözden geçirir.

### Workday — ilan yayındayken doğrudan `/apply` bağlantısı 404 verebilir (#6417)

- **Belirti:** Doğrudan `.../job/<slug>/apply` adresine giden bir bağlantı (çoğunlukla `utm_*`/`source=` parametreli, öne çıkarılmış bir LinkedIn gönderisinden) "Sorry, the page you are looking for doesn't exist" gösterir. Aynı URL `/apply` olmadan tam ilan metnini açar. `check-liveness.mjs` kendisine verilen URL'yi kontrol eder ve Workday API yolu `/apply`'ı korur; bu yüzden yayındaki bir ilan süresi dolmuş gibi görünebilir.
- **Ajan:** İlanı kapanmış olarak kaydetme. Önce `/apply` ekini ve sorgu dizesini (`utm_*`, `source=`) kaldır, sonra yayında olup olmadığı kontrolünü çalıştır, ilanı bu liste URL'sinden aç ve sayfanın kendi Apply düğmesini kullan. O liste de yoksa ilan kapanmıştır ve normal kapanmış ilan işlemleri uygulanır.
- **Aday:** 404'ü kendi tarayıcısında görürse, başlaması için ona liste URL'sini ver.

### SuccessFactors ailesi — yüklenen özgeçmiş kayıtlı profilden sessizce ayrışabilir (#1870)

- **Belirti:** Bazı ATS portalları (SuccessFactors ailesinde doğrulandı; başkalarında da olası) yüklenen özgeçmişi bir kez ayrıştırıp saklar ve sonraki bir yeniden yüklemede veya profil düzenlemesinde güvenilir biçimde yeniden ayrıştırmaz. Portalın iç kaydı, adayın gönderdiğini düşündüğü dosyadan sessizce uzaklaşabilir; özellikle ilk profil oluşturulduktan *sonra* eklenen iş geçmişi kayıtlarında. Hata, uyarı veya adaya gösterilen bir fark yoktur; kayıp ancak sonradan biri (ör. görüşmede kayıtlı profili okuyan bir işe alım uzmanı) boşluğu fark ederse ortaya çıkar. Bu, #1560 (career-ops'un bir kariyer sitesini okuması) ve #1741 (takılan bir pipeline'ı kurtarma) ile aynı şey değildir: burada gönderilen içeriği bozan işverenin kendi sistemidir.
- **Ajan:** Bu portallardan biri üzerinden yapılan bir gönderimden sonra, portal "profilimi önizle", "gönderilen özgeçmişi görüntüle" veya "başvuruyu gözden geçir" gibi bir adım sunuyorsa, başvuru akışını kapatmadan önce bunu adaya **zorunlu kontrol** olarak göster; yalnızca yüklemenin başarılı olduğunu teyit edip durma. Aday daha sonra belirli bir sağlayıcıda kırpılma veya uyuşmazlık olduğunu doğrularsa raporda işaretle ve adaydan aynı sağlayıcı üzerinden yürüyen diğer etkin başvuruları da kontrol etmesini iste (`modes/apply.md` → Step 9). Doğrulanmış tek bir vaka, o sağlayıcıdaki diğer süren başvurularda da aynı şeyin olmuş olma ihtimalini artırır.
- **Aday:** Profil/özgeçmiş önizleme adımı varsa kullanır ve başvuruyu bitmiş saymadan önce gerçek iş geçmişiyle karşılaştırır. Önizleme adımı yoksa portalın gerçekte neyi sakladığını doğrulamanın şu an bir yolu yoktur; bunu sessizliğin başarı anlamına geldiğini varsaymak yerine bilinen bir kör nokta olarak ele al.

## Kritik Kural

**Adayın onayı olmadan hiçbir şeye tıklama, form gönderme.**
Doldur, taslak oluştur, hazırla — ama "Gönder" veya "Başvur" düğmesine basmak her zaman adayın kararıdır.
