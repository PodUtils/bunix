set -e
sync
fstrim /data || true
/usr/lib/podos/web-snapshot golden
# A start that ends before the copy has its new identity is a cold boot from this disk. The unit web-identity must then name it.
rm -f /var/lib/podos/named
sync
