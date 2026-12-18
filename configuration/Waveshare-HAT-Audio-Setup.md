# Waveshare Audio HAT Setup Guide
## For Raspberry Pi Zero 2W

This guide covers the installation and configuration of Waveshare audio HATs (specifically the WM8960 Audio HAT) on a Raspberry Pi Zero 2W.

**Quick Start Summary:**
1. Enable I2S in `/boot/firmware/config.txt` (add `dtoverlay=wm8960-soundcard`)
2. Create `/etc/asound.conf` with dmix configuration (see MCLK Configuration Issue section)
3. Reboot and test with `aplay` or `ffmpeg`

**Important:** The custom Waveshare driver may not compile on recent kernels. The built-in kernel driver with ALSA dmix configuration (documented in Troubleshooting section) provides the most reliable solution.

---

## Prerequisites

- Raspberry Pi Zero 2W
- Waveshare WM8960 Audio HAT
- Raspberry Pi OS (Raspbian) installed
- Internet connection for downloading drivers

**Important:** The drivers only work with Raspberry Pi OS (Raspbian). Other Linux distributions are not supported.

---

## Driver Installation

The WM8960 Audio HAT requires custom drivers to be installed. Follow these steps:

### 1. Clone the Driver Repository

```bash
git clone https://github.com/waveshare/WM8960-Audio-HAT
cd WM8960-Audio-HAT
```

### 2. Run the Installation Script

```bash
sudo ./install.sh
```

### 3. Reboot Your Pi

```bash
sudo reboot
```

The installation script will build and install the necessary kernel drivers for the audio HAT.

---

## Verification

After rebooting, verify that the sound card is recognized by the system:

### List Playback Devices
```bash
aplay -l
```

### List Recording Devices
```bash
arecord -l
```

You should see output similar to this:

```
**** List of PLAYBACK Hardware Devices ****
card 1: wm8960soundcard [wm8960-soundcard], device 0: bcm2835-i2s-wm8960-hifi wm8960-hifi-0 []
  Subdevices: 1/1
  Subdevice #0: subdevice #0
```

The device name should be `wm8960-soundcard`.

---

## User Permissions

If you encounter permission issues when trying to use the audio device, ensure your user is part of the audio group:

```bash
sudo adduser $USER audio
```

After adding yourself to the audio group, log out and log back in (or reboot) for the changes to take effect.

---

## Testing Audio

### Record Audio
Record a 10-second audio clip using the built-in microphones:

```bash
arecord -D hw:1,0 -f S32_LE -r 16000 -c 2 test.wav
```

Press Ctrl+C to stop recording early, or wait for the specified duration.

### Play Audio
Play back the recorded audio through the HAT:

```bash
aplay -D hw:1,0 test.wav
```

### Record and Playback Simultaneously
```bash
arecord -f cd -Dhw:1 | aplay -Dhw:1
```

---

## Troubleshooting

### MCLK Configuration Issue (CRITICAL - Required Fix)

**Problem:** The WM8960 codec requires a master clock (MCLK) signal, but the Raspberry Pi Zero 2W doesn't provide one by default. This causes the error:
```
[alsa @ 0x...] cannot set parameters (Invalid argument)
Could not write header for output file #0 (incorrect codec parameters ?): Input/output error
wm8960 1-001a: No MCLK configured
```

**Solution:** Configure ALSA to use software mixing (dmix) which bypasses the MCLK requirement.

#### Step 1: Create ALSA Configuration File

Create `/etc/asound.conf` with the following content:

```bash
sudo nano /etc/asound.conf
```

Add this configuration:

```
# Default PCM and control device - explicitly set to Waveshare WM8960 (card 1)
defaults.pcm.card 1
defaults.ctl.card 1

pcm.!default {
    type plug
    slave.pcm "dmixer"
}

pcm.dmixer {
    type dmix
    ipc_key 1024
    ipc_key_add_uid false
    ipc_perm 0666
    slave {
        pcm "hw:1,0"
        period_time 0
        period_size 1024
        buffer_size 8192
        rate 44100
        channels 2
    }
    bindings.0 0
    bindings.1 1
}

ctl.!default {
    type hw
    card 1
}
```

**Note:** This configuration:
- **Explicitly sets default device to card 1** (prevents audio from going to HDMI on card 0)
- Uses card 1 (wm8960-soundcard) - adjust if your card number is different
- Sets up software mixing (dmix) to allow multiple applications to play audio simultaneously
- Configures appropriate buffer sizes and sample rate for the WM8960
- Uses proper bindings syntax (bindings.0, bindings.1 instead of nested braces)

#### Step 2: Verify Configuration

After creating the file, test audio playback:

```bash
# Test with a simple tone (if ffmpeg is installed)
ffmpeg -f lavfi -i 'sine=frequency=440:duration=2' -f alsa default

# Or test with an existing audio file
aplay your_audio_file.wav
```

The audio should now play without errors!

### Kernel Compatibility Issues

**Important:** As of October 2025, there are known compatibility issues with certain kernel versions:

- **Kernel 6.6.51** (current on Pi Zero 2W): The Waveshare driver may fail to compile with errors about incompatible pointer types
- **Kernel 6.12.2+**: Recent kernel API changes require updated drivers

**Workaround:** Instead of using the custom Waveshare driver, use the built-in kernel driver with the ALSA dmix configuration (see MCLK Configuration Issue above). This approach:
- Works with all kernel versions
- Doesn't require compiling custom drivers
- Provides stable audio playback

**Alternative:** If you must use the Waveshare custom driver, check their GitHub repository for kernel-specific branches:
```bash
cd WM8960-Audio-HAT
git fetch --all
git branch -r  # List available branches
git checkout v6.12  # Example: checkout branch for kernel 6.12
sudo ./install.sh
```

### 64-bit OS Issues
If you're using 64-bit Raspberry Pi OS and encounter kernel errors during installation, you may need to:

1. Add configuration to `/boot/config.txt`
2. Reboot
3. Run the installation script again

### No Audio Output from 3.5mm Jack
If the 3.5mm jack has no audio output, try restarting the audio service:

```bash
sudo systemctl restart wm8960-soundcard
```

### Driver Shows Installed But Device Not Listed
If `aplay -l` shows no wm8960 device:

1. Check your user is in the audio group (see User Permissions section)
2. Try running with sudo: `sudo aplay -l`
3. Reinstall the driver:
   ```bash
   cd WM8960-Audio-HAT
   sudo ./uninstall.sh
   sudo reboot
   sudo ./install.sh
   sudo reboot
   ```

### Noise Issues
If you experience audio noise problems:

1. Reinstall the driver
2. Test with the pre-configured OS image from Waveshare (if available)
3. Ensure your power supply is adequate (the Pi Zero 2W should use a quality 5V 2.5A+ power supply)

---

## Advanced Configuration

### Saving ALSA Settings
If you want to modify and save custom ALSA settings:

```bash
sudo alsactl --file=/etc/wm8960-soundcard/wm8960_asound.state store
```

### Uninstalling the Driver
If you need to uninstall or upgrade the driver:

```bash
cd WM8960-Audio-HAT
sudo ./uninstall.sh
sudo reboot
```

---

## Hardware Features

The WM8960 Audio HAT includes:

- **Audio Codec:** WM8960 low power stereo CODEC
- **Interface:** I2S communication with Raspberry Pi
- **Microphones:** Dual high-quality MEMS silicon microphones (stereo recording)
- **3.5mm Jack:** Standard headphone output (4-segment OMTP standard)
- **Speaker Outputs:** Dual-channel speaker interface (LP/LN for left, RP/RN for right)
- **Features:** Supports stereo, 3D surround sound effects

---

## Additional Resources

- [Waveshare WM8960 Product Page](https://www.waveshare.com/wm8960-audio-hat.htm)
- [GitHub Driver Repository](https://github.com/waveshare/WM8960-Audio-HAT)
- [Waveshare Wiki](https://www.waveshare.com/wiki/WM8960_Audio_HAT)

---

## Notes

- The WM8960 Audio HAT does **not** feature external microphone input pins on the 3.5mm jack - only the built-in MEMS microphones can be used for recording
- The headphone jack is a 4-segment national standard (OMTP) jack
- The HAT is compatible with Raspberry Pi Zero/Zero W/Zero 2W/2B/3B/3B+/4B and newer models

---

## Configuration Summary for EGOS-Module-Audio

The EGOS-Module-Audio `audio.js` component is configured to use the ALSA `default` device, which relies on the `/etc/asound.conf` configuration described in the MCLK Configuration Issue section above. This approach:

- **Works with all kernel versions** (no custom driver compilation needed)
- **Bypasses MCLK issues** through software mixing
- **Allows multiple audio streams** simultaneously via dmix
- **Provides automatic format conversion** through the `plughw` plugin

The audio module will use the command:
```bash
ffmpeg -nostdin -loglevel error -i <audio-file> -ac 2 -ar 44100 -acodec pcm_s16le -f alsa default
```

This sends audio to the ALSA `default` device which is configured via `/etc/asound.conf` to route to the WM8960 soundcard with appropriate buffering and format conversion.

---

*Last Updated: October 31, 2025*