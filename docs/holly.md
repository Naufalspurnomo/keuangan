# Holly, asisten keuangan di WhatsApp

Panggil dengan nama, tag nomor bot, atau balas pesan Holly.

- `Holly saldo semua dompet`
- `Holly pengeluaran bulan ini paling besar apa?`
- `Holly buatkan PDF transaksi minggu ini`
- `Holly catat beli cat 500rb project ...`

Menanya hanya membaca data. Mencatat hanya dari nomor di `ALLOWED_SENDER_IDS`.

Sebuah grup dipercaya setelah nomor terdaftar memanggil Holly di sana, lalu semua anggotanya bisa bertanya.
Panggil Holly hanya di grup internal, atau isi `HOLLY_GROUP_IDS` untuk mengunci daftar grupnya.

## Sikap di grup

- Dipanggil: selalu menanggapi, dengan balasan singkat, data dari pembukuan, atau emoji.
- Tidak dipanggil: bawaannya diam. Paling sering satu balasan tiap 10 menit dan satu emoji tiap 5 menit.
- Laporan transaksi, perintah, dan foto nota tetap masuk ke alur pencatatan.
- `Holly diem dulu` membuatnya tidak nimbrung sejam. `Holly boleh nimbrung lagi` membatalkannya.
- Perkenalkan orang sambil tag ("Holly, ini @... namanya Putri, admin") supaya diingat. Hanya perkenalan dari nomor terdaftar yang disimpan, dan peran itu bukan izin apa pun.

Di grup yang dipercaya, pesan yang dipertimbangkan Holly beserta beberapa baris obrolan terakhir dikirim ke penyedia model AI yang dipilih di dashboard.

## Keandalan laporan keuangan

- Holly menggunakan snapshot ledger yang sama sepanjang satu pembacaan. Jika worker
  harus melanjutkan run baca-saja dari snapshot yang sudah berubah, laporan ditahan
  agar hasil alat lama dan baru tidak tercampur.
- Nominal rupiah diperiksa terhadap field keuangan hasil alat pada run yang sama.
  Pesan pengguna, riwayat percakapan, dan angka di catatan transaksi bukan bukti.
  Kalkulator tidak boleh menjadi sumber nominal historis tanpa input yang ditopang
  hasil alat. Pasangan label/nominal yang dapat dikenali (misalnya pemasukan,
  pengeluaran, selisih, saldo, laba bersih) juga diperiksa.
- Jika pemeriksaan gagal, Holly mencoba memperbaiki satu kali. Jika masih gagal,
  WhatsApp dan dashboard hanya menampilkan pemberitahuan bahwa laporan ditahan;
  file dan draft jawaban tidak dapat diunduh sebagai laporan terverifikasi.
  Pencatatan yang sudah dikonfirmasi tetap tercatat; ulangi pembacaan tanpa
  mengulang transaksi.
- Untuk evaluasi tahun tertentu, gunakan tanggal awal dan akhir. Ranking project
  berperiode mencakup project yang bertransaksi dalam periode tersebut, berdasarkan
  arus kas pada periode itu. Status project tetap status saat ini; bukan rekonstruksi
  status per akhir tahun. Laba/investor sepanjang umur project tidak dicampur dengan
  selisih kas periode. Ringkasan juga membedakan bulan yang memiliki transaksi dari
  bulan tanpa transaksi, yang **tidak** membuktikan pembukuan lengkap.

Batas penting: pemeriksaan nominal dan label umum ini bukan audit akuntansi lengkap.
Ia belum membuktikan seluruh klaim bebas-format, atribusi angka ke project/periode
tertentu, persentase, jumlah project historis, kelengkapan pembukuan, atau dokumen
kontrak yang dibaca dari layanan terpisah. Keputusan material tetap memerlukan
rekonsiliasi ledger dan dokumen; tahap berikutnya adalah klaim terstruktur yang
mengikat metric, periode, unit/project, dan sumber bukti sebelum dirender.
