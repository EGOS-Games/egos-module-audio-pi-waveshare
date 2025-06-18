#!/bin/bash
# Script to test direct ALSA audio output on Raspberry Pi

echo "==================================================="
echo "ALSA Audio Test Script"
echo "==================================================="

# Kill any processes using audio devices
echo -e "\n1. Releasing audio devices:"
echo "---------------------------------------------------"
sudo fuser -k /dev/snd/* 2>/dev/null || echo "No processes using audio devices"

# List audio devices
echo -e "\n2. Available ALSA devices:"
echo "---------------------------------------------------"
aplay -l

# Set volume
echo -e "\n3. Setting volume:"
echo "---------------------------------------------------"
# Try different volume controls that might be available
echo "Setting Speaker volume..."
amixer -c 0 sset 'Speaker' 100% unmute || echo "Speaker control not available"
echo "Setting Headphone volume..."
amixer -c 0 sset 'Headphone' 100% unmute || echo "Headphone control not available"
echo "Setting Master volume..."
amixer -c 0 sset 'Master' 100% unmute || echo "Master control not available"
echo "Setting PCM volume..."
amixer -c 0 sset 'PCM' 100% unmute || echo "PCM control not available"

# Test with speaker-test
echo -e "\n4. Testing with speaker-test (sine wave):"
echo "---------------------------------------------------"
echo "Playing test tone through hardware device 0,0 for 3 seconds..."
speaker-test -D hw:0,0 -c 2 -t sine -l 1

# Test with aplay
echo -e "\n5. Testing with aplay:"
echo "---------------------------------------------------"
# Generate a test WAV file
echo "Creating test WAV file..."
sox -n -r 44100 -c 2 /tmp/test-tone.wav synth 3 sine 440

echo "Playing test WAV with aplay on hardware device 0,0..."
aplay -D hw:0,0 /tmp/test-tone.wav

# Test with mpg123
echo -e "\n6. Testing with mpg123:"
echo "---------------------------------------------------"
# Check if we have a sample MP3 to test with
TEST_MP3="/tmp/audio-player-cache/232fdeafd49614ee80938321315bc326.mp3"
if [ -f "$TEST_MP3" ]; then
    echo "Found cached MP3, playing with mpg123..."
    mpg123 -o alsa -a hw:0,0 "$TEST_MP3"
else
    echo "No test MP3 found. Downloading a sample..."
    wget -q -O /tmp/test.mp3 https://download.samplelib.com/mp3/sample-3s.mp3
    echo "Playing downloaded sample..."
    mpg123 -o alsa -a hw:0,0 /tmp/test.mp3
fi

# Check ALSA configuration
echo -e "\n7. ALSA configuration:"
echo "---------------------------------------------------"
cat /proc/asound/cards

# Check permissions
echo -e "\n8. Checking audio device permissions:"
echo "---------------------------------------------------"
ls -la /dev/snd/

echo -e "\nSetup and testing complete!"
echo "If you still don't hear audio:"
echo "1. Check your physical connections and speaker power"
echo "2. Try a different audio output (headphones vs speakers)"
echo "3. Try rebooting the system"
echo "4. Verify the sound card is properly detected"