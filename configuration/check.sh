#!/bin/bash
# Script to install required audio tools on Raspberry Pi

# Update package lists
sudo apt update

# Install sox with MP3 support
sudo apt install -y sox libsox-fmt-mp3

# Install aplay (usually comes with alsa-utils)
sudo apt install -y alsa-utils

# Install mpg123 as a fallback player
sudo apt install -y mpg123

# Check installations
echo "Checking installations:"
echo "---------------------"
which sox && echo "sox: Installed" || echo "sox: Not found"
which aplay && echo "aplay: Installed" || echo "aplay: Not found"
which mpg123 && echo "mpg123: Installed" || echo "mpg123: Not found"

# Check audio devices
echo -e "\nAvailable audio devices:"
echo "---------------------"
aplay -l

# Test permissions for audio group
echo -e "\nAudio group permissions:"
echo "---------------------"
groups $(whoami) | grep -q audio && echo "User is in audio group" || echo "User is NOT in audio group"

# Add user to audio group if needed
if ! groups $(whoami) | grep -q audio; then
    echo "Adding user to audio group..."
    sudo usermod -a -G audio $(whoami)
    echo "You may need to log out and back in for this to take effect"
fi

echo -e "\nSetup complete!"