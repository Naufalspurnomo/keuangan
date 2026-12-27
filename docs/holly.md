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
