#!/bin/bash
# Script to diagnose and troubleshoot audio issues on Raspberry Pi

echo "=============================================="
echo "Audio Device Troubleshooting"
echo "=============================================="

# Check ALSA settings
echo -e "\n1. Checking ALSA settings:"
echo "----------------------------------------------"
amixer -c 0 || echo "No mixer settings available for card 0"

# Check what's using the sound device
echo -e "\n2. Checking what processes are using sound devices:"
echo "----------------------------------------------"
lsof | grep snd || echo "No processes found using sound devices"

# Check audio group and permissions
echo -e "\n3. Checking audio group and permissions:"
echo "----------------------------------------------"
ls -la /dev/snd/
groups $(whoami) | grep -q audio && echo "User is in audio group" || echo "User is NOT in audio group"

# Check for any blocking ALSA configuration issues
echo -e "\n4. Checking ALSA configuration:"
echo "----------------------------------------------"
cat /proc/asound/cards
cat /etc/asound.conf 2>/dev/null || echo "No system-wide ALSA config file"
cat ~/.asoundrc 2>/dev/null || echo "No user ALSA config file"

# Test audio playback with speaker-test
echo -e "\n5. Testing basic audio output with speaker-test:"
echo "----------------------------------------------"
echo "Running speaker-test for card 0 (will run briefly)"
speaker-test -c 2 -l 1 -t sine -D hw:0,0 &
spkpid=$!
sleep 2
kill $spkpid 2>/dev/null
echo "Speaker test completed"

# Check if pulseaudio is running and potentially interfering
echo -e "\n6. Checking if PulseAudio is running:"
echo "----------------------------------------------"
ps aux | grep pulse[a]udio || echo "PulseAudio not running"

# Try to play a test sound with different methods
echo -e "\n7. Testing audio with different players:"
echo "----------------------------------------------"
echo "Testing with aplay:"
find /usr/share -name "*.wav" -type f | head -1 | xargs aplay -D hw:0,0 2>&1 || echo "aplay test failed"

echo "Testing with mpg123 (will be quiet if successful):"
mpg123 -o alsa -a hw:0,0 -t /dev/urandom 2>&1 >/dev/null &
mp3pid=$!
sleep 2
kill $mp3pid 2>/dev/null
echo "mpg123 test completed"

echo -e "\n8. Summary:"
echo "----------------------------------------------"
aplay -l
echo -e "\nIf you're having audio issues, consider:"
echo "1. Check if another process is using the audio device"
echo "2. Try rebooting to reset the audio devices"
echo "3. Check if your audio files are valid"
echo "4. Try using a different sound card or device"
echo "5. Set explicit permissions: sudo chmod -R 777 /dev/snd/"