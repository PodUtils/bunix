# The target of the last save is active until a restore. A second save must start it again.
systemctl -q is-active web-presnapshot.target && systemctl start web-restored.target
/usr/lib/podos/web-snapshot pre
