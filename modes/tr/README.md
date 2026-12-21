# career-ops — Türkçe Modlar (`modes/tr/`)

Bu klasör, Türkiye iş piyasasında iş arayanlar veya Türkçe ilanlarla çalışanlar için career-ops modlarının Türkçe çevirilerini içerir.

## Ne Zaman Kullanılır?

Aşağıdaki koşullardan en az biri geçerliyse `modes/tr/` kullan:

- Ağırlıklı olarak **Türkçe iş ilanlarına** başvuruyorsun (Kariyer.net, Yenibiris.com, Secretcv.com, LinkedIn TR)
- **CV dilinin** Türkçe olmasını veya ilana göre TR/EN arasında geçiş yapmayı istiyorsun
- **Doğal Türkçe** yanıtlar ve ön yazılar gerekiyor — makine çevirisi değil
- **Türkiye'ye özgü sözleşme maddeleriyle** uğraşman gerekiyor: kıdem tazminatı, ihbar süresi, SGK, net/brüt maaş farkı, yemek kartı, TÜFE zammı

İlanların çoğu İngilizce ise standart `modes/` klasörünü kullanmaya devam et.

## Nasıl Etkinleştirilir?

### Yol 1 — Oturum bazında, komutla

Oturumun başında Claude'a açıkça söyle:

> "Bundan sonra `modes/tr/` altındaki Türkçe modları kullan."

veya

> "Değerlendirme ve başvuruları Türkçe yap — `modes/tr/_shared.md` ve `modes/tr/is-ilani.md` kullan."

### Yol 2 — Kalıcı olarak, profil üzerinden

`config/profile.yml` dosyasına dil tercihini ekle:

```yaml
language:
  output: tr
  modes_dir: modes/tr
```

career-ops yönlendiricisi her oturumda `config/profile.yml` içindeki `language.modes_dir` değerini okur ve `modes/tr/` altındaki modları kendisi yükler. Ajana bunu hatırlatman gerekmez.

## Mevcut Modlar

| Dosya | Kaynak | Amaç |
|-------|--------|------|
| `_shared.md` | `modes/_shared.md` (EN) | Paylaşılan bağlam, arketipler, global kurallar, Türkiye piyasa özelinde terimler |
| `is-ilani.md` | `modes/oferta.md` (EN) | Tek bir ilanın tam değerlendirmesi (Bloklar A-H) |
| `basvuru.md` | `modes/apply.md` (EN) | Başvuru formu için canlı asistan |
| `pipeline.md` | `modes/pipeline.md` (EN) | URL gelen kutusu / biriktirilmiş ilanlar için ikinci beyin |
| `project.md` | `modes/project.md` (EN) | Portfolyo projesi değerlendirmesi |
| `training.md` | `modes/training.md` (EN) | Eğitim ve kurs değerlendirmesi |
| `tracker.md` | `modes/tracker.md` (EN) | Başvuru takipçisi |
| `auto-pipeline.md` | `modes/auto-pipeline.md` (EN) | Tam otomatik süreç (ilan çıkarma, değerlendirme, pdf, yanıt taslağı) |
| `interview-prep.md` | `modes/interview-prep.md` (EN) | Mülakat hazırlığı |
| `deep.md` | `modes/deep.md` (EN) | Derinlemesine şirket araştırması |
| `contacto.md` | `modes/contacto.md` (EN) | İletişim / Soğuk e-posta şablonları |
| `ofertas.md` | `modes/ofertas.md` (EN) | Teklif karşılaştırma / değerlendirme |
| `patterns.md` | `modes/patterns.md` (EN) | Başvuru örüntüleri analizi |
| `followup.md` | `modes/followup.md` (EN) | Takip / Durum kontrolü |
| `cover.md` | `modes/cover.md` (EN) | Ön yazı hazırlama |
| `email.md` | `modes/email.md` (EN) | E-posta taslakları |
| `scan.md` | `modes/scan.md` (EN) | Portal Tarayıcı (İş Keşfi) |
| `batch.md` | `modes/batch.md` (EN) | Toplu (Batch) değerlendirme çalıştırıcısı |
| `pdf.md` | `modes/pdf.md` (EN) | Özgeçmiş PDF Üreticisi |

## Türkiye'ye Özgü Piyasa Kapsamı

`_shared.md` dosyası aşağıdaki Türkiye'ye özgü kavramları kapsar:

- **SGK** — Sosyal güvenlik primleri ve brüt/net maaş hesabı
- **Kıdem tazminatı** — Her hizmet yılı için yasal tazminat
- **İhbar süresi** — Kanuni bildirim süreleri (2-8 hafta, kıdeme göre)
- **Deneme süresi** — En fazla 2 ay. Toplu iş sözleşmesiyle 4 aya kadar uzatılabilir (4857 sayılı İş Kanunu, m. 15).
- **Yıllık izin** — Kıdeme göre 14-26 gün yasal minimum
- **Prim/Bonus** — Performans primleri
- **Yemek kartı** — Ticket Restaurant, Sodexo, Multinet gibi kartlar
- **Özel sağlık sigortası** — SGK'ya ek sigorta (premium yan hak)
- **Servis** — İşveren ulaşımı
- **TÜFE zammı** — Enflasyona endeksli yıllık zam
- **İş Kanunu No. 4857** — Temel iş kanunu referansı

## Türkçe Olmayan Terimler

Kasıtlı olarak çevrilmedi — standart teknik kelime dağarcığı:

- `cv.md`, `pipeline`, `tracker`, `report`, `score`, `archetype`, `proof point`
- Araç adları (`Playwright`, `WebSearch`, `WebFetch`, `Read`, `Write`, `Edit`, `Bash`)
- Takipçideki durum değerleri (`Evaluated`, `Applied`, `Interview`, `Offer`, `Rejected`)
- Kod parçacıkları, dosya yolları, komutlar

Modlar, İstanbul ve Ankara'daki gerçek mühendislik ekiplerinde konuşulduğu gibi Türkçe teknik dil kullanır: Türkçe akıcı metin, yaygın kullanımda yerleşmiş İngilizce teknik terimler. "Pipeline" kelimesinin zorla "boru hattı"na çevrilmesi gibi uygulamalardan kaçınılmıştır.

## Kelime Kılavuzu

Modları özelleştirirken veya genişletirken bu kelime dağarcığına uy — tutarlı bir ton sağlar:

| İngilizce | Türkçe (bu kod tabanında) |
|-----------|--------------------------|
| Job posting | İş ilanı |
| Application | Başvuru |
| Cover letter | Ön yazı |
| Resume / CV | Özgeçmiş |
| Salary | Maaş / Ücret |
| Compensation | Ücret paketi (maaş + yan haklar) |
| Skills | Beceriler |
| Interview | Mülakat |
| Hiring manager | İşe alım yöneticisi / Hiring Manager |
| Recruiter | İK uzmanı / Recruiter |
| Requirements | Gereksinimler |
| Career history | İş deneyimi |
| Notice period | İhbar süresi |
| Probation | Deneme süresi |
| Annual leave | Yıllık izin |
| Severance pay | Kıdem tazminatı |
| Gross / Net salary | Brüt / Net maaş |
| Social security | SGK |
| Permanent employment | Belirsiz süreli sözleşme |
| Fixed-term employment | Belirli süreli sözleşme |
| Remote / Hybrid | Uzaktan / Hibrit |
| Meal card | Yemek kartı |
| Private health insurance | Özel sağlık sigortası |
| Company shuttle | Servis |
| Inflation adjustment | TÜFE zammı / Enflasyon zammı |

## Katkı

Bir çeviriyi iyileştirmek veya başka bir modu Türkçeleştirmek istersen:

1. `CONTRIBUTING.md`'ye göre bir Issue aç
2. Yukarıdaki kelime kılavuzuna uy — tutarlı ton için
3. Kelimesi kelimesine çeviri değil, anlam ve deyim bakımından doğal çeviri yap
4. Yapısal öğeleri (Blok A-H, tablolar, kod blokları, araç talimatları) aynen koru
5. PR açmadan önce gerçek bir Türkçe ilan (Kariyer.net veya Yenibiris.com) üzerinde test et
