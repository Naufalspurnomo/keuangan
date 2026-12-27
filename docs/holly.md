# Holly, asisten keuangan di WhatsApp

Panggil dengan nama, tag nomor bot, atau balas pesan Holly.

- `Holly saldo semua dompet`
- `Holly pengeluaran bulan ini paling besar apa?`
- `Holly buatkan PDF transaksi minggu ini`
- `Holly catat beli cat 500rb project ...`

Menanya hanya membaca data. Mencatat hanya dari nomor di `ALLOWED_SENDER_IDS`.

Sebuah grup dipercaya setelah nomor terdaftar memanggil Holly di sana, lalu semua anggotanya bisa bertanya.
Panggil Holly hanya di grup internal, atau isi `HOLLY_GROUP_IDS` untuk mengunci daftar grupnya.
