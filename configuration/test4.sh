#!/bin/bash

# HDMI Audio Device Diagnostic Script
# This script helps identify the correct HDMI audio device name for SoX/play commands

# Text formatting
BOLD='\033[1m'
GREEN='\033[0;32m'
RED='\033[0;31m'
YELLOW='\033[0;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

echo -e "${BOLD}===== HDMI AUDIO DEVICE DIAGNOSTIC =====${NC}"
echo ""

# Check if required tools are installed
command -v aplay >/dev/null 2>&1 || { echo -e "${RED}Error: aplay not found. Please install ALSA utilities.${NC}"; exit 1; }
command -v play >/dev/null 2>&1 || { echo -e "${RED}Error: play not found. Please install SoX.${NC}"; exit 1; }

# Array to store working devices
declare -a working_devices

echo -e "${BLUE}[1] Listing all audio devices:${NC}"
APLAY_OUTPUT=$(aplay -l)
echo "$APLAY_OUTPUT"
echo ""

echo -e "${BLUE}[2] Identifying HDMI devices:${NC}"
# Parse output to find HDMI devices
while IFS= read -r line; do
    if [[ $line == *"hdmi"* ]] || [[ $line == *"HDMI"* ]]; then
        # Extract card and device numbers
        if [[ $line =~ card\ ([0-9]+) ]] && [[ $line =~ device\ ([0-9]+) ]]; then
            CARD="${BASH_REMATCH[1]}"
            DEVICE="${BASH_REMATCH[2]}"
            DEVICE_NAME="hw:$CARD,$DEVICE"
            echo -e "Found HDMI device: ${YELLOW}$DEVICE_NAME${NC} - $line"

            # Add to test array
            HDMI_DEVICES+=("$DEVICE_NAME")
            HDMI_DESCRIPTIONS+=("$line")
        fi
    fi
done <<< "$APLAY_OUTPUT"

if [ ${#HDMI_DEVICES[@]} -eq 0 ]; then
    echo -e "${YELLOW}No HDMI devices found in aplay output.${NC}"
fi
echo ""

echo -e "${BLUE}[3] Testing detected HDMI devices...${NC}"
# Test each HDMI device
for i in "${!HDMI_DEVICES[@]}"; do
    DEVICE="${HDMI_DEVICES[$i]}"
    DESC="${HDMI_DESCRIPTIONS[$i]}"

    echo -e "\nTesting HDMI device: ${YELLOW}$DEVICE${NC} ($DESC)"

    # Try to play a short tone to test the device
    echo "Running: play -n -d $DEVICE synth 0.5 sine 440 2>/dev/null"
    if play -n -d "$DEVICE" synth 0.5 sine 440 rate 48k >/dev/null 2>&1; then
        echo -e "${GREEN}✓ Device $DEVICE test SUCCEEDED!${NC}"
        working_devices+=("$DEVICE|$DESC")
    else
        echo -e "${RED}✗ Device $DEVICE test FAILED.${NC}"
    fi
done

echo -e "\n${BLUE}[4] Testing alternative HDMI device names...${NC}"
# Alternative device names to try
ALTERNATIVE_DEVICES=(
    "plughw:CARD=HDMI,DEV=0"
    "plughw:CARD=HDMI"
    "plughw:CARD=PCH,DEV=3"
    "plughw:CARD=PCH,DEV=7"
    "plughw:CARD=PCH,DEV=8"
    "hdmi"
    "hdmi:CARD=0,DEV=0"
    "hdmi:CARD=1,DEV=0"
    "hdmi:CARD=0"
    "hdmi:CARD=1"
    "default:CARD=HDMI"
)

for DEVICE in "${ALTERNATIVE_DEVICES[@]}"; do
    echo -e "\nTesting alternative device: ${YELLOW}$DEVICE${NC}"

    # Try to play a short tone to test the device
    echo "Running: play -n -d \"$DEVICE\" synth 0.5 sine 440 2>/dev/null"
    if play -n -d "$DEVICE" synth 0.5 sine 440 rate 48k >/dev/null 2>&1; then
        echo -e "${GREEN}✓ Device $DEVICE test SUCCEEDED!${NC}"
        working_devices+=("$DEVICE|Alternative format: $DEVICE")
    else
        echo -e "${RED}✗ Device $DEVICE test FAILED.${NC}"
    fi
done

# Generate report
echo -e "\n${BLUE}=== DIAGNOSTIC RESULTS ===${NC}"

if [ ${#working_devices[@]} -gt 0 ]; then
    echo -e "${GREEN}Found ${#working_devices[@]} working HDMI devices:${NC}"

    # Print each working device
    for i in "${!working_devices[@]}"; do
        IFS='|' read -r device desc <<< "${working_devices[$i]}"
        echo -e "${i+1}. ${BOLD}${device}${NC} - $desc"
    done

    # Get the first working device
    IFS='|' read -r recommended_device desc <<< "${working_devices[0]}"

    echo -e "\n${GREEN}=== RECOMMENDED CONFIGURATION ===${NC}"
    echo -e "Update your code with this device name:"
    echo -e "${YELLOW}if (outputDevice === 1) {${NC}"
    echo -e "${YELLOW}    // HDMI output${NC}"
    echo -e "${YELLOW}    playArgs.unshift('-d', '$recommended_device');${NC}"
    echo -e "${YELLOW}}${NC}"

    echo -e "\nOr add this to your constructor:"
    echo -e "${YELLOW}this.hdmiDeviceName = '$recommended_device';${NC}"

    # Also test volume control with this device
    echo -e "\n${BLUE}Testing volume control with recommended device...${NC}"
    for vol in 0.2 0.5 0.8; do
        echo -e "Testing ${YELLOW}vol $vol${NC} with $recommended_device"
        if play -n -d "$recommended_device" synth 0.5 sine 440 vol $vol >/dev/null 2>&1; then
            echo -e "${GREEN}✓ Volume $vol test SUCCEEDED!${NC}"
        else
            echo -e "${RED}✗ Volume $vol test FAILED.${NC}"
        fi
    done
else
    echo -e "${RED}No working HDMI devices found.${NC}"
    echo -e "${YELLOW}Potential issues:${NC}"
    echo "1. HDMI audio is not enabled in your system"
    echo "2. No HDMI connection is active"
    echo "3. Your system requires additional configuration"

    echo -e "\n${YELLOW}Suggestions:${NC}"
    echo "- Check if HDMI is connected and an audio-capable display is attached"
    echo "- Run 'sudo modprobe snd_hda_intel' to ensure HDMI audio drivers are loaded"
    echo "- Check your system's audio configuration with 'alsamixer'"
    echo "- Try 'pavucontrol' if you're using PulseAudio"
fi

echo -e "\n${BOLD}===== DIAGNOSTIC COMPLETE =====${NC}"