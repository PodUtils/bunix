s=$(systemctl is-system-running --wait)
if [ "$s" = running ]; then echo ready; else echo "$s"; systemctl --failed --no-legend; fi
