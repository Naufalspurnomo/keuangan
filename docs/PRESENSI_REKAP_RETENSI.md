# Rekap dan retensi Presensi

Satu sesi terdiri dari check-in dan check-out. Durasi hanya dihitung untuk sesi selesai.
Hari pengerjaan mengikuti tanggal check-in dalam zona Asia/Jakarta.
Filter tanggal mencakup sesi yang bersinggungan dengan rentang. Durasi sesi selesai
dihitung penuh satu kali dalam hasil tersebut.

Purge menggunakan masa simpan yang sudah dikonfigurasi. Ketika pasangan selesai
melewati batas, hanya foto yang dibersihkan. Metadata sesi tetap tersimpan.
Foto sesi yang masih terbuka atau masih memenuhi syarat percobaan ulang WhatsApp
tidak dibersihkan. Sebelum pembersihan, file dipindahkan ke karantina. Penulisan
metadata menggunakan kunci yang sama dengan presensi dan backup. Proses berikutnya
memulihkan atau menghapus file karantina sesuai metadata yang tersimpan.

Data yang sudah dihapus oleh purge versi sebelumnya tidak dapat dibuat kembali
dari aplikasi. Pemulihannya membutuhkan backup yang sudah diverifikasi. Retensi
salinan foto pada WhatsApp dan pada backup memiliki pengaturan tersendiri.

Ekspor Excel dan PDF memakai hasil filter saat diminta. Durasi dalam menit dan
waktu WIB. Untuk filter “Perlu diperiksa”, ekspor dinonaktifkan karena status
ketersediaan gambar juga bergantung pada hasil pemuatan di browser.
