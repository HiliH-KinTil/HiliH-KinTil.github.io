/*
 * Keuanganku versi aplikasi: buka dengan PIN 6 angka atau sidik jari.
 * - PIN diatur pemilik lewat web Keuanganku (menu "📱 Aplikasi HP") dan diperiksa oleh Apps Script, bukan oleh HP.
 * - PIN benar = tanda masuk sementara (12 jam, hanya di memori).
 * - Sidik jari: setelah PIN benar, HP boleh menyimpan tanda perangkat (30 hari). Tanda itu hanya dipakai setelah
 *   sidik jari dikenali sensor HP (WebAuthn, pemeriksaan pengguna di HP).
 * - Kalau URL jalur data belum diisi (config.js), aplikasi berjalan dengan data contoh (mode pratinjau, PIN apa saja).
 */
(function () {
  const URL_API = (window.KEU_API_URL || '').trim();
  const DEMO = !URL_API;
  const K_BIO = 'keuBioId', K_TANDA = 'keuTandaHp', K_TERAKHIR = 'keuAktif', K_TOLAK_BIO = 'keuTolakBio';
  const BATAS_DIAM = 3 * 60 * 1000; // minta buka kunci lagi setelah 3 menit di latar belakang
  const simpan = (k, v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (e) {} };
  const ambil = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  // Bersihkan sisa versi lama (kode rahasia & PIN lokal)
  ['keuKode', 'keuPin', 'keuPinGagal'].forEach(k => simpan(k, null));

  const HARI_BUKA = new Date().toDateString();
  let tanda = null;            // tanda masuk yang dipakai sekarang
  // Data awal yang ikut terkirim saat login (hutang, keuangan, wifi, tabungan): permintaan pertama tiap jenis
  // langsung dijawab dari sini tanpa menghubungi server lagi
  let awal = null;
  const terpakai = {};
  const simpanAwal = a => { if (a && !sudahBuka) awal = a; };
  let bukaResolve, terbuka = new Promise(r => { bukaResolve = r; });
  let sudahBuka = false;

  const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const dariB64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const acakByte = n => crypto.getRandomValues(new Uint8Array(n));
  // Gambar sidik jari (garis, ikut warna teks). Bentuk dari ikon "fingerprint" Lucide (lisensi ISC).
  const SIDIK = (ukuran) => '<svg class="sidik" width="' + ukuran + '" height="' + ukuran + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4"/><path d="M14 13.12c0 2.38 0 6.38-1 8.88"/><path d="M17.29 21.02c.12-.6.43-2.3.5-3.02"/>' +
    '<path d="M2 12a10 10 0 0 1 18-6"/><path d="M2 16h.01"/><path d="M21.8 16c.2-2 .131-5.354 0-6"/><path d="M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2"/>' +
    '<path d="M8.65 22c.21-.66.45-1.32.57-2"/><path d="M9 6.8a6 6 0 0 1 9 5.2v2"/></svg>';

  async function kirim(isi, batas) {
    if (DEMO) {
      await new Promise(r => setTimeout(r, 300));
      if (isi.fn === 'masukPin') return { ok: true, data: { tanda: 'demo-sesi', jam: 12, awal: isi.awal ? { getData: MOCK.getData(), getKeuangan: MOCK.getKeuangan(), getWifi: MOCK.getWifi(), getTabungan: MOCK.getTabungan() } : undefined } }; // eslint-disable-line no-undef
      if (isi.fn === 'tandaPerangkat') return { ok: true, data: { tanda: 'demo-perangkat', hari: 30 } };
      if (isi.fn === 'cek') return { ok: true, data: { jenis: 'perangkat' } };
      if (isi.fn === 'muatAwal') return { ok: true, data: { getData: MOCK.getData(), getKeuangan: MOCK.getKeuangan(), getWifi: MOCK.getWifi(), getTabungan: MOCK.getTabungan() } }; // eslint-disable-line no-undef
      try { return { ok: true, data: MOCK[isi.fn](...(isi.args || [])) }; } catch (e) { return { ok: false, error: e.message }; } // eslint-disable-line no-undef
    }
    let res;
    const henti = new AbortController(), jam = setTimeout(() => henti.abort(), batas || 60000);
    try {
      try { res = await fetch(URL_API, { method: 'POST', body: JSON.stringify(isi), redirect: 'follow', signal: henti.signal }); }
      catch (e) { throw new Error('Tidak bisa terhubung. Periksa internet lalu coba lagi.'); }
      try { return await res.json(); } catch (e) { throw new Error('Jawaban server tidak terbaca. Coba lagi.'); }
    } finally { clearTimeout(jam); }
  }

  const bioTersedia = async () => {
    try { return !!(window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()); }
    catch (e) { return false; }
  };

  // ---------- Tampilan layar kunci ----------
  const gaya = document.createElement('style');
  gaya.textContent = `
    #kunci { position: fixed; inset: 0; z-index: 9999; display: flex; flex-direction: column; align-items: center; justify-content: center;
      gap: 10px; padding: 24px; color: #fff; text-align: center; font: 15px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      background: radial-gradient(120% 70% at 100% 0%, rgba(255,255,255,.12), transparent 60%), linear-gradient(160deg, #0f766e, #134e4a); }
    #kunci[hidden] { display: none; }
    #kunci .logo { width: 72px; height: 72px; border-radius: 18px; box-shadow: 0 8px 24px rgba(0,0,0,.25); }
    #kunci h1 { font-size: 20px; margin: 6px 0 0; }
    #kunci p { margin: 0; opacity: .9; max-width: 320px; font-size: 14px; }
    #kunci .pesan { min-height: 20px; color: #fde68a; font-size: 13px; max-width: 320px; }
    #kunci .titik { display: flex; gap: 12px; margin: 10px 0 6px; }
    #kunci .titik i { width: 14px; height: 14px; border-radius: 50%; border: 2px solid #fff; }
    #kunci .titik i.isi { background: #fff; }
    #kunci .pad { display: grid; grid-template-columns: repeat(3, 68px); gap: 12px; margin-top: 6px; }
    #kunci .pad button { height: 60px; border-radius: 50%; border: none; background: rgba(255,255,255,.16); color: #fff; font-size: 22px; font-weight: 600; cursor: pointer; }
    #kunci .pad button:active { background: rgba(255,255,255,.32); }
    #kunci .pad button:disabled { opacity: .4; }
    #kunci .pad .kosong { background: none; }
    #kunci .pad .jari { display: grid; place-items: center; }
    #kunci .sidik { display: block; }
    #kunci .utama { padding: 12px 22px; border-radius: 12px; border: none; background: #fff; color: #0f766e; font-weight: 700; font-size: 15px; cursor: pointer; }
    #kunci .tipis { background: none; border: none; color: #fff; opacity: .85; text-decoration: underline; cursor: pointer; font-size: 13px; padding: 6px; }
    #kunci .jari-besar { width: 104px; height: 104px; border-radius: 50%; display: grid; place-items: center; margin: 8px 0; background: rgba(255,255,255,.14); }
    #kunci .demo { position: absolute; top: 14px; left: 50%; transform: translateX(-50%); background: #fde68a; color: #713f12; font-size: 12px; font-weight: 700; padding: 4px 10px; border-radius: 99px; white-space: nowrap; }
  `;
  document.head.appendChild(gaya);
  const layar = document.createElement('div');
  layar.id = 'kunci';
  layar.hidden = true;
  const logo = '<img class="logo" src="ikon-192.png" alt="">';
  const pesan = m => { const el = layar.querySelector('.pesan'); if (el) el.textContent = m || ''; };
  function tampil(html) { layar.innerHTML = (DEMO ? '<span class="demo">Mode contoh · PIN apa saja · data tidak tersimpan</span>' : '') + html; layar.hidden = false; }
  function selesai() {
    layar.hidden = true;
    simpan(K_TERAKHIR, String(Date.now()));
    if (!sudahBuka) { sudahBuka = true; bukaResolve(); }
    else { if (antre.length) kirimAntre(); else segarkan(); }
    info();
  }

  // Layar PIN (+ tombol sidik jari kalau sudah diaktifkan di HP ini)
  function layarPin(info) {
    const adaBio = !!(ambil(K_BIO) && ambil(K_TANDA));
    let isi = '', sibuk = false;
    tampil(logo + '<h1>Keuanganku</h1><p>Masukkan PIN untuk membuka.</p><div class="titik">' + '<i></i>'.repeat(6) + '</div>' +
      '<div class="pesan">' + (info || '') + '</div><div class="pad">' + [1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => '<button data-n="' + n + '">' + n + '</button>').join('') +
      (adaBio ? '<button class="jari" data-jari aria-label="Buka dengan sidik jari">' + SIDIK(30) + '</button>' : '<button class="kosong" disabled></button>') +
      '<button data-n="0">0</button><button data-n="x" aria-label="Hapus">⌫</button></div>');
    const titik = () => layar.querySelectorAll('.titik i').forEach((t, i) => t.classList.toggle('isi', i < isi.length));
    const kunciPad = v => layar.querySelectorAll('.pad button').forEach(b => { if (!b.classList.contains('kosong')) b.disabled = v; });
    layar.querySelector('.pad').onclick = async e => {
      if (e.target.closest('[data-jari]')) return bukaBio();
      const b = e.target.closest('button[data-n]');
      if (!b || sibuk) return;
      if (b.dataset.n === 'x') isi = isi.slice(0, -1); else if (isi.length < 6) isi += b.dataset.n;
      titik();
      if (isi.length < 6) return;
      sibuk = true; kunciPad(true); pesan('Memeriksa…');
      try {
        await muatLokal;
        const d = await kirim({ fn: 'masukPin', pin: isi, awal: !sudahBuka });
        if (d.ok) { tanda = d.data.tanda; simpanAwal(d.data.awal); if (d.data.awal) simpanBagian(d.data.awal); pesan(''); return setelahPin(); }
        pesan(d.error || 'PIN tidak diterima.');
      } catch (err) { pesan(err.message); }
      isi = ''; titik(); sibuk = false; kunciPad(false);
    };
    if (adaBio && !info) setTimeout(bukaBio, 300);
  }

  // Setelah PIN benar: tawarkan sidik jari sekali (kalau HP mendukung dan belum aktif)
  async function setelahPin() {
    if (ambil(K_BIO) && ambil(K_TANDA)) return selesai();
    if (ambil(K_TOLAK_BIO) || !(await bioTersedia())) return selesai();
    tampil(logo + '<div class="jari-besar">' + SIDIK(64) + '</div><h1>Buka dengan sidik jari?</h1><p>Lain kali cukup tempel sidik jari. PIN tetap bisa dipakai kapan saja.</p>' +
      '<div class="pesan"></div><button class="utama" id="kBioYa">Aktifkan sidik jari</button><button class="tipis" id="kBioNanti">Nanti saja</button>');
    layar.querySelector('#kBioNanti').onclick = () => { simpan(K_TOLAK_BIO, '1'); selesai(); };
    layar.querySelector('#kBioYa').onclick = async () => {
      pesan('Tempel sidik jari…');
      try {
        const cred = await navigator.credentials.create({ publicKey: {
          rp: { name: 'Keuanganku', id: location.hostname },
          user: { id: acakByte(16), name: 'keuanganku', displayName: 'Keuanganku' },
          challenge: acakByte(32),
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
          authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
          timeout: 60000,
        } });
        const d = await kirim({ fn: 'tandaPerangkat', t: tanda });
        if (!d.ok) throw new Error(d.error || 'Gagal mengaktifkan sidik jari.');
        simpan(K_BIO, b64(cred.rawId)); simpan(K_TANDA, d.data.tanda);
        selesai();
      } catch (err) {
        pesan(err && err.name === 'NotAllowedError' ? 'Dibatalkan. Bisa diaktifkan lagi nanti.' : (err.message || 'Sidik jari gagal diaktifkan.'));
      }
    };
  }

  // Buka dengan sidik jari: sensor HP memeriksa jari, lalu tanda perangkat dipakai
  async function bukaBio() {
    const id = ambil(K_BIO), t = ambil(K_TANDA);
    if (!id || !t) return layarPin();
    pesan('Tempel sidik jari…');
    try {
      await navigator.credentials.get({ publicKey: {
        challenge: acakByte(32), allowCredentials: [{ type: 'public-key', id: dariB64(id) }], userVerification: 'required', timeout: 60000,
      } });
    } catch (err) { return pesan(err && err.name === 'NotAllowedError' ? 'Sidik jari dibatalkan. Pakai PIN atau coba lagi.' : 'Sidik jari tidak bisa dipakai. Pakai PIN.'); }
    const lokal = await muatLokal;
    // Data sudah ada di HP: langsung buka, data terbaru dan pemeriksaan tanda masuk menyusul diam-diam
    if (sudahBuka && tanda) return selesai();
    if (!sudahBuka && lokal) { tanda = t; awal = lokal; salinan = salin(lokal); dariHp = true; return selesai(); }
    pesan('Membuka…');
    try {
      const d = await kirim({ fn: 'cek', t, awal: !sudahBuka });
      if (d.ok) { tanda = t; simpanAwal(d.data.awal); if (d.data.awal) simpanBagian(d.data.awal); return selesai(); }
      // Tanda kedaluwarsa (30 hari) atau PIN sudah diganti: minta PIN sekali, sidik jari diaktifkan ulang otomatis
      simpan(K_TANDA, null); simpan(K_BIO, null); simpan(K_TOLAK_BIO, null);
      layarPin('Sidik jari perlu diperbarui. Masukkan PIN sekali.');
    } catch (err) { pesan(err.message); }
  }

  document.addEventListener('DOMContentLoaded', () => { document.body.appendChild(layar); layarPin(); });

  // Kunci lagi setelah ditinggal lama
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { if (layar.hidden) simpan(K_TERAKHIR, String(Date.now())); return; }
    // Sudah ganti hari: muat ulang supaya tanggal dan bulan di layar ikut berganti
    if (sudahBuka && new Date().toDateString() !== HARI_BUKA && !document.querySelector('dialog[open]')) return location.reload();
    if (sudahBuka && antre.length) kirimAntre();
    const t = Number(ambil(K_TERAKHIR) || 0);
    if (sudahBuka && layar.hidden && Date.now() - t > BATAS_DIAM) layarPin();
  });

  // ---------- Dipakai Index.html ----------
  window.APLIKASI = {
    demo: DEMO,
    async panggil(fn, args) {
      await terbuka;
      const baca = /^get/.test(fn);
      // Permintaan pertama (tanpa argumen) dijawab dari data yang sudah ada di HP / ikut terkirim saat login
      if (baca && awal && awal[fn] !== undefined && !terpakai[fn] && !(args && args.length)) {
        terpakai[fn] = true;
        return salin(awal[fn]);
      }
      // Yang lain harus menunggu input yang masih antre, supaya urutannya tidak tertukar
      await tungguKosong();
      if (!baca) { awal = null; mutasi++; }
      const d = await kirim({ fn, args: args || [], t: tanda }, 120000);
      if (d.ok) { simpanBagian(bagian(fn, d.data)); return d.data; }
      if (d.sesi) sesiHabis();
      throw new Error(d.error || 'Gagal menghubungi server.');
    },
    kunci() { layarPin(); },
    /** Index mendaftarkan: terima(bagian) = pakai data baru, gagal() = ada input yang ditolak. */
    pasang(h) { pengguna = h; },
    awal() { return awal ? salin(awal) : null; },
    tertunda() { return antre.map(x => ({ fn: x.fn, args: salin(x.args) })); },
    /** Simpan input ke antrean di HP. true = sudah aman tersimpan di HP dan akan dikirim. */
    async antre(fn, args, label) {
      const item = { id: 'i' + b64(acakByte(18)), fn, args: salin(args), label: label || fn, waktu: Date.now(), coba: 0 };
      antre.push(item);
      try { await tulis('antre', antre); } catch (e) { antre = antre.filter(x => x !== item); return false; }
      mutasi++; awal = null;
      info();
      kirimAntre();
      return true;
    },
    /** Dipanggil Index setelah data pertama tampil. */
    siap() { siapIndex = true; if (antre.length) { perluSegar = true; kirimAntre(); } else if (dariHp) segarkan(); dariHp = false; },
  };

  // ---------- Salinan terenkripsi di HP (IndexedDB, AES-GCM; kuncinya tidak bisa dibaca keluar) ----------
  let dbJanji = null;
  function db() {
    return dbJanji || (dbJanji = new Promise((ya, tidak) => {
      const r = indexedDB.open('keuanganku', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => ya(r.result);
      r.onerror = () => { dbJanji = null; tidak(r.error); };
    }));
  }
  const toko = async (mode, fn) => {
    const d = await db();
    return new Promise((ya, tidak) => {
      const tx = d.transaction('kv', mode), r = fn(tx.objectStore('kv'));
      tx.oncomplete = () => ya(r && r.result);
      tx.onerror = tx.onabort = () => tidak(tx.error || new Error('Penyimpanan HP gagal'));
    });
  };
  let kunciJanji = null;
  function kunciAes() {
    return kunciJanji || (kunciJanji = (async () => {
      let kk = await toko('readonly', s => s.get('kunci'));
      if (!kk) {
        kk = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
        await toko('readwrite', s => s.put(kk, 'kunci'));
      }
      return kk;
    })().catch(e => { kunciJanji = null; throw e; }));
  }
  // Penulisan dijalankan berurutan supaya yang lama tidak menimpa yang baru
  let giliran = Promise.resolve();
  function tulis(nama, isi) {
    const teks = JSON.stringify(isi);
    const kerja = giliran.then(async () => {
      const iv = acakByte(12);
      const buf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await kunciAes(), new TextEncoder().encode(teks));
      await toko('readwrite', s => s.put({ iv, buf }, nama));
    });
    giliran = kerja.catch(() => {});
    return kerja;
  }
  async function baca(nama) {
    const v = await toko('readonly', s => s.get(nama));
    if (!v) return null;
    return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: v.iv }, await kunciAes(), v.buf)));
  }
  const hapusData = () => { salinan = {}; giliran = giliran.then(() => toko('readwrite', s => s.delete('data'))).catch(() => {}); };

  // Hasil tiap perintah termasuk bagian data yang mana
  function bagian(fn, data) {
    if (!data) return {};
    if (fn === 'transaksiTabungan') return { getKeuangan: data.keu, getTabungan: data.tabungan };
    if (/Tabungan$/.test(fn)) return { getTabungan: data };
    if (/^(getWifi|wifi)/.test(fn)) return { getWifi: data };
    if (/^(getKeuangan|addTransaksi|deleteTransaksi|catatUntung)$/.test(fn)) return { getKeuangan: data };
    return { getData: data };
  }
  let salinan = {};
  function simpanBagian(b) {
    if (DEMO) return;
    Object.keys(b).forEach(x => { if (b[x]) salinan[x] = salin(b[x]); });
    if (JENIS.every(x => salinan[x])) tulis('data', salinan).catch(() => {});
  }

  // ---------- Antrean input ----------
  let antre = [], gagalan = [], mengirim = false, perluSegar = false, mutasi = 0, pengguna = null, siapIndex = false, dariHp = false, ulangNanti = 0, putus = false, akhirInfo = 0;
  const JENIS = ['getData', 'getKeuangan', 'getWifi', 'getTabungan'];
  function salin(x) { return x === undefined ? x : JSON.parse(JSON.stringify(x)); }
  // Penolakan yang tidak akan berubah walau dikirim ulang
  const TETAP = /sudah berubah|sudah penuh|wajib|harus|tidak ditemukan|tidak dikenal|tidak valid|Belum ada cicilan|Isi tabungan|terlalu panjang|belum ada di sheet|Pilih /i;

  async function kirimAntre() {
    clearTimeout(ulangNanti);
    if (mengirim || !antre.length || !tanda || !siapIndex) return;
    mengirim = true;
    let hasil = {};
    try {
      while (antre.length && tanda) {
        const item = antre[0];
        info();
        // Nomor unik di server disimpan 60 hari; kiriman yang terlalu lama tidak dikirim otomatis
        if (Date.now() - item.waktu > 30 * 86400000) { await tolak(item, 'terlalu lama belum terkirim'); continue; }
        let d;
        try { d = await kirim({ fn: item.fn, args: item.args, t: tanda, id: item.id }, 120000); putus = false; }
        catch (e) { putus = true; nanti(15000); break; }
        if (d.ok) {
          antre = antre.filter(x => x !== item);
          await tulis('antre', antre).catch(() => {});
          // Tanpa data balasan, atau pembayaran wifi (ikut mengubah keuangan): ambil semua data terbaru
          if (!d.data || item.fn === 'wifiSimpan') perluSegar = true;
          Object.assign(hasil, bagian(item.fn, d.data));
        } else if (d.sesi) { sesiHabis(); break; }
        else if (TETAP.test(d.error || '') || ++item.coba >= 4) await tolak(item, d.error || 'ditolak server');
        else { tulis('antre', antre).catch(() => {}); nanti(3000 * item.coba); break; }
      }
    } finally { mengirim = false; }
    if (!antre.length) {
      if (perluSegar) segarkan();
      else if (Object.keys(hasil).length) { simpanBagian(hasil); pengguna && pengguna.terima(salin(hasil)); }
      akhirInfo = Date.now();
    }
    info();
  }
  function nanti(ms) { clearTimeout(ulangNanti); ulangNanti = setTimeout(kirimAntre, ms); }
  async function tolak(item, alasan) {
    antre = antre.filter(x => x !== item);
    gagalan.push({ label: item.label, alasan, ringkas: ringkas(item) });
    perluSegar = true;
    await tulis('gagal', gagalan).catch(() => {});
    await tulis('antre', antre).catch(() => {});
  }
  function ringkas(item) {
    const a = item.args || [], rp = n => 'Rp ' + Number(n).toLocaleString('id-ID');
    const o = a[0] && typeof a[0] === 'object' && !Array.isArray(a[0]) ? a[0] : null;
    if (o && o.nominal) return [o.kategori || o.nama, rp(o.nominal), o.tanggal].filter(Boolean).join(' · ');
    if (item.fn === 'payInstallment') return rp(a[2]);
    if (item.fn === 'payMany') return a[0].length + ' cicilan';
    if (item.fn === 'wifiSimpan') return a[1] + (typeof a[3] === 'number' ? ' · ' + rp(a[3]) : '');
    return '';
  }
  /** Ambil data terbaru dari sheet (bukan dari simpanan server). Dibuang kalau selagi menunggu ada input baru. */
  async function segarkan() {
    if (!tanda || antre.length) { perluSegar = true; return; }
    const saat = mutasi;
    try {
      const d = await kirim({ fn: 'muatAwal', segar: true, t: tanda }, 120000);
      if (d.ok) {
        putus = false;
        if (saat !== mutasi || antre.length) { perluSegar = true; if (!antre.length) nanti2(); return; }
        perluSegar = false;
        simpanBagian(d.data);
        pengguna && pengguna.terima(salin(d.data));
      } else if (d.sesi) sesiHabis();
      else nanti2();
    } catch (e) { putus = true; nanti2(); }
    info();
  }
  let segarNanti = 0;
  function nanti2() { clearTimeout(segarNanti); segarNanti = setTimeout(() => { if (!layar.hidden && !tanda) return; segarkan(); }, 20000); }
  async function tungguKosong() {
    if (!antre.length || !siapIndex) return;
    kirimAntre();
    const mulai = Date.now();
    while (antre.length) {
      if (putus || Date.now() - mulai > 90000) throw new Error('Masih ada ' + antre.length + ' input yang belum terkirim. Tunggu sampai terkirim, lalu coba lagi.');
      await new Promise(r => setTimeout(r, 150));
    }
  }
  function sesiHabis() {
    if (tanda && tanda === ambil(K_TANDA)) { simpan(K_TANDA, null); simpan(K_BIO, null); simpan(K_TOLAK_BIO, null); }
    tanda = null;
    hapusData(); // input yang belum terkirim tetap disimpan dan dikirim setelah PIN dimasukkan
    layarPin('Sesi berakhir. Masukkan PIN.');
  }

  // ---------- Tanda status ----------
  const pil = document.createElement('div');
  pil.id = 'antreInfo'; pil.setAttribute('role', 'status'); pil.hidden = true;
  gaya.textContent += `
    #antreInfo { position: fixed; z-index: 9000; left: 50%; bottom: calc(84px + env(safe-area-inset-bottom)); transform: translateX(-50%); max-width: calc(100vw - 32px);
      padding: 7px 14px; border-radius: 99px; background: #134e4a; color: #fff; font: 600 13px system-ui, sans-serif; box-shadow: 0 4px 16px rgba(0,0,0,.3); text-align: center; }
    #antreInfo[hidden] { display: none; }
    #antreInfo.putus { background: #92400e; } #antreInfo.gagal { background: #b42318; border-radius: 14px; text-align: left; cursor: pointer; }
  `;
  function info() {
    clearTimeout(info._t);
    pil.className = '';
    if (gagalan.length) {
      pil.className = 'gagal'; pil.hidden = false;
      pil.textContent = '⚠️ Gagal disimpan: ' + gagalan.map(g => (g.ringkas || g.label) + ' (' + g.alasan + ')').join('; ') + '. Periksa datanya, lalu input ulang kalau belum ada. Ketuk untuk menutup.';
    } else if (antre.length && putus) { pil.className = 'putus'; pil.hidden = false; pil.textContent = '📶 ' + antre.length + ' input belum terkirim. Aman di HP, dikirim saat tersambung.'; }
    else if (antre.length) { pil.hidden = false; pil.textContent = '⏳ Menyimpan' + (antre.length > 1 ? ' ' + antre.length + ' input' : '') + '…'; }
    else if (Date.now() - akhirInfo < 2500) { pil.hidden = false; pil.textContent = '✓ Tersimpan di sheet'; info._t = setTimeout(info, 2600); }
    else if (putus && sudahBuka) { pil.className = 'putus'; pil.hidden = false; pil.textContent = '📶 Tidak tersambung. Menampilkan data terakhir.'; }
    else pil.hidden = true;
  }
  pil.onclick = () => { if (gagalan.length) { gagalan = []; tulis('gagal', gagalan).catch(() => {}); info(); } };
  document.addEventListener('DOMContentLoaded', () => document.body.appendChild(pil));
  window.addEventListener('online', () => { putus = false; kirimAntre(); if (perluSegar) segarkan(); });

  // Dibaca sekali saat aplikasi dibuka, sebelum layar kunci dilepas
  const muatLokal = (async () => {
    try { antre = (await baca('antre')) || []; gagalan = (await baca('gagal')) || []; } catch (e) {}
    try { return DEMO ? null : await baca('data'); } catch (e) { return null; }
  })();
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist().catch(() => {}); } catch (e) {}
})();
