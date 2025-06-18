#!/bin/bash
# Script to configure PulseAudio and test audio output

echo "==================================================="
echo "PulseAudio Setup and Test Script"
echo "==================================================="

# Check PulseAudio status
echo -e "\n1. Checking PulseAudio status:"
echo "---------------------------------------------------"
pulseaudio --check && echo "PulseAudio is running" || echo "PulseAudio is not running"

# List audio devices
echo -e "\n2. Available PulseAudio sinks (output devices):"
echo "---------------------------------------------------"
pactl list sinks short

# Set default sink (uncomment and modify if needed)
echo -e "\n3. Setting default output device:"
echo "---------------------------------------------------"
# Get the first available sink
DEFAULT_SINK=$(pactl list sinks short | head -n 1 | cut -f 1)
echo "Setting default sink to: $DEFAULT_SINK"
pactl set-default-sink $DEFAULT_SINK

# Unmute and set volume
echo -e "\n4. Unmuting and setting volume:"
echo "---------------------------------------------------"
pactl set-sink-mute $DEFAULT_SINK 0
pactl set-sink-volume $DEFAULT_SINK 100%
echo "Sink unmuted and volume set to 100%"

# Test with simple sound
echo -e "\n5. Testing with simple tone..."
echo "---------------------------------------------------"
# Create a simple test tone
sox -n -r 44100 -c 2 /tmp/test-tone.wav synth 3 sine 440
echo "Playing test tone through PulseAudio..."
paplay /tmp/test-tone.wav

echo -e "\n6. Testing with mpg123..."
echo "---------------------------------------------------"
# Check if we have a sample MP3 to test with
TEST_MP3="/tmp/audio-player-cache/232fdeafd49614ee80938321315bc326.mp3"
if [ -f "$TEST_MP3" ]; then
    echo "Found cached MP3, playing with mpg123..."
    mpg123 -o pulse --quiet "$TEST_MP3"
else
    echo "No test MP3 found. Downloading a sample..."
    wget -q -O /tmp/test.mp3 https://download.samplelib.com/mp3/sample-3s.mp3
    echo "Playing downloaded sample..."
    mpg123 -o pulse --quiet /tmp/test.mp3
fi

echo -e "\n7. PulseAudio configuration:"
echo "---------------------------------------------------"
pacmd dump

echo -e "\n8. Checking for volume issues:"
echo "---------------------------------------------------"
pactl list sinks | grep -A 15 "Sink #$DEFAULT_SINK" | grep -E "Volume|Mute"

echo -e "\nSetup and testing complete!"
echo "If you still don't hear audio, check your physical connections and speaker power."