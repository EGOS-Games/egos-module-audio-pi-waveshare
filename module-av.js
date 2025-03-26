const EgosTouchscreen = require("./components/output/touchscreen");
const EgosAudio = require("./components/output/audio");
const EgosVideo = require("./components/output/video");
const { logger } = require("./utils/logger");
const MQTTClient = require("./utils/mqtt-client");

const CLIENT_ID = 'av-0000';

class AVModule {
    constructor() {
        this.audio = new EgosAudio();
        this.touchscreen = new EgosTouchscreen();
        this.hdmi1 = new EgosVideo();
        this.hdmi2 = new EgosVideo();

        // Track active audio streams
        this.activeAudioStreams = new Map();

        // Initialize MQTT client
        this.mqttClient = new MQTTClient({
            clientId: CLIENT_ID,
            devices: [
                { id: 'video1', type: "video", name: "Video 1" },
                { id: 'video2', type: "video", name: "Video 2" },
                { id: 'touchscreen1-input', type: "touchscreen-input", name: "Touchscreen Input" },
                { id: 'touchscreen1-output', type: "touchscreen-output", name: "Touchscreen Output" },
                { id: 'audio1', type: "audio", name: "Audio" }
            ]
        });

        this.setupEventHandlers();
    }

    setupEventHandlers() {
        this.audio.on('trackComplete', (data) => {
            logger.info('Audio track completed:', data);
            if (data.id) {
                // Remove from active streams
                this.activeAudioStreams.delete(data.id);

                // Add this explicit logging to see what's happening
                logger.info(`Removed completed track ${data.id} from activeAudioStreams`);

                // Important: Log the remaining tracked URLs to help with debugging
                const remainingTracks = Array.from(this.activeAudioStreams.entries())
                    .map(([id, info]) => ({id, url: info.track, trackIndex: info.trackIndex}));
                logger.info(`Remaining tracked tracks after completion: ${JSON.stringify(remainingTracks)}`);
            }
            this.publishAudioState();
        });

        this.audio.on('playStart', (data) => {
            logger.info('Audio playback started:', data);
            if (data.id && data.track) {
                // Store with full details including output device and trackIndex
                this.activeAudioStreams.set(data.id, {
                    track: data.track,
                    volume: data.volume,
                    balance: data.balance,
                    outputDevice: data.outputDevice,
                    loop: data.loop,
                    trackIndex: data.trackIndex
                });

                logger.info(`Added track ${data.id} to activeAudioStreams with trackIndex ${data.trackIndex}, now tracking ${this.activeAudioStreams.size} streams`);
            }
            this.publishAudioState();
        });

        this.audio.on('pause', (data) => {
            logger.info('Audio paused:', data);
            // Ensure we don't lose track of the stream by preserving it in activeAudioStreams
            if (data.id && !this.activeAudioStreams.has(data.id)) {
                logger.warn(`Stream ${data.id} not found in activeAudioStreams during pause, re-adding it`);
                if (data.track) {
                    this.activeAudioStreams.set(data.id, {
                        track: data.track,
                        // Default values since we don't have the originals
                        volume: 1,
                        balance: 0.5,
                        trackIndex: data.trackIndex
                    });
                }
            }
            this.publishAudioState();
        });

        this.audio.on('resume', (data) => {
            logger.info('Audio resumed:', data);
            // Ensure stream is still tracked
            if (data.id && !this.activeAudioStreams.has(data.id)) {
                logger.warn(`Stream ${data.id} not found in activeAudioStreams during resume, re-adding it`);
                if (data.track) {
                    this.activeAudioStreams.set(data.id, {
                        track: data.track,
                        // Default values since we don't have the originals
                        volume: 1,
                        balance: 0.5,
                        trackIndex: data.trackIndex
                    });
                }
            }
            this.publishAudioState();
        });

        this.audio.on('stop', (data) => {
            logger.info('Audio stopped:', data);
            if (data.id) {
                this.activeAudioStreams.delete(data.id);
            }
            this.publishAudioState();
        });

        this.audio.on('error', (data) => {
            logger.error('Audio error:', data);
            if (data.id) {
                this.activeAudioStreams.delete(data.id);
            }
            this.publishAudioState();
        });

        this.audio.on('loopStatusChange', (data) => {
            logger.info('Audio loop status changed:', data);
            if (data.id && this.activeAudioStreams.has(data.id)) {
                const streamInfo = this.activeAudioStreams.get(data.id);
                streamInfo.loop = data.loop;
            }
            this.publishAudioState();
        });

        this.audio.on('volumeChange', (data) => {
            logger.info('Audio volume changed:', data);
            this.publishAudioState();
        });

        // Set up MQTT message handlers
        this.mqttClient.onOutputMessage('video1', (message) => {
            logger.info("Received Video 1 message: ", message);
            switch (message.command) {
                case 'play':
                    this.hdmi1.play();
                    break;
                case 'pause':
                    this.hdmi1.pause();
                    break;
                case 'stop':
                    this.hdmi1.stop();
                    break;
                case 'volume':
                    this.hdmi1.setVolume(message.volume);
                    break;
            }
        });

        this.mqttClient.onOutputMessage('video2', (message) => {
            logger.info("Received Video 2 message: ", message);
            switch (message.command) {
                case 'play':
                    this.hdmi2.play();
                    break;
                case 'pause':
                    this.hdmi2.pause();
                    break;
                case 'stop':
                    this.hdmi2.stop();
                    break;
                case 'volume':
                    this.hdmi2.setVolume(message.volume);
                    break;
            }
        });

        // Update the MQTT message handler in module-av.js to support trackIndex

        this.mqttClient.onOutputMessage('audio1', (message) => {
            logger.info("Received Audio message: ", JSON.stringify(message));

            // Track indexes to track IDs mapping
            const trackIndexMap = new Map();

            // Populate trackIndexMap with current streams
            // This maps UI track indexes to internal stream IDs
            const availableStreams = Array.from(this.audio.audioStreams.entries());
            availableStreams.forEach(([id, info]) => {
                if (info.trackIndex !== undefined) {
                    trackIndexMap.set(info.trackIndex, id);
                }
            });

            logger.info(`Current track index mapping: ${JSON.stringify(Array.from(trackIndexMap.entries()))}`);

            // Log available streams for debugging
            const debugStreams = availableStreams.map(([id, info]) => ({
                id: id,
                url: info.url,
                isPaused: info.isPaused,
                loop: info.loop,
                trackIndex: info.trackIndex
            }));
            logger.info(`Current streams before processing command: ${JSON.stringify(debugStreams)}`);

            try {
                // Extract the output device parameter if present
                const outputDevice = message.outputDevice !== undefined ? parseInt(message.outputDevice) : null;
                const trackIndex = message.trackIndex !== undefined ? parseInt(message.trackIndex) : null;

                // Get trackId from index if available
                let trackId = null;
                if (trackIndex !== null) {
                    trackId = trackIndexMap.get(trackIndex);
                    logger.info(`Mapped trackIndex ${trackIndex} to trackId ${trackId || 'not found'}`);
                } else if (message.trackId) {
                    trackId = message.trackId;
                }

                switch (message.command) {
                    case 'play':
                        if (message.url) {
                            // First check if this track index already has a stream assigned
                            const existingIdForIndex = trackIndexMap.get(trackIndex);

                            if (existingIdForIndex) {
                                const existingStream = this.audio.audioStreams.get(existingIdForIndex);

                                // If URL has changed, stop the old stream
                                if (existingStream && existingStream.url !== message.url) {
                                    logger.info(`URL changed for trackIndex ${trackIndex}, stopping previous stream ${existingIdForIndex}`);
                                    this.audio.stopStream(existingIdForIndex);
                                    trackIndexMap.delete(trackIndex);
                                } else if (existingStream) {
                                    // URL is the same, just handle play/pause state
                                    if (existingStream.isPaused) {
                                        logger.info(`Stream ${existingIdForIndex} is paused, resuming it`);
                                        this.audio.resumeStream(existingIdForIndex);
                                    }

                                    // Update loop status if needed
                                    if (message.loop !== undefined && existingStream.loop !== message.loop) {
                                        this.audio.setLoopStatus(existingIdForIndex, message.loop);
                                        logger.info(`Updated loop status for stream ${existingIdForIndex} to ${message.loop}`);
                                    }

                                    // We've handled the existing stream, so return
                                    return;
                                }
                            }

                            // Check if URL is already playing in a different track index
                            const audioPlayerStreams = Array.from(this.audio.audioStreams.entries());
                            const existingPlayerStream = audioPlayerStreams.find(([id, stream]) => stream.url === message.url);

                            if (existingPlayerStream) {
                                const [streamId, stream] = existingPlayerStream;
                                logger.info(`URL already playing as stream ${streamId} in audio player at trackIndex ${stream.trackIndex}`);

                                // If the existing stream has a different trackIndex, stop it and create a new one
                                if (stream.trackIndex !== trackIndex) {
                                    logger.info(`Stream has different trackIndex (${stream.trackIndex} vs ${trackIndex}), stopping and creating new`);
                                    this.audio.stopStream(streamId);
                                } else {
                                    // Same trackIndex, just manage pause state
                                    if (stream.isPaused) {
                                        logger.info(`Stream is paused, resuming it`);
                                        this.audio.resumeStream(streamId);
                                    }

                                    // Update loop status if needed
                                    if (message.loop !== undefined && stream.loop !== message.loop) {
                                        this.audio.setLoopStatus(streamId, message.loop);
                                        logger.info(`Updated loop status for stream ${streamId} to ${message.loop}`);
                                    }

                                    return;
                                }
                            }

                            // The track isn't in the audio player's active streams with this index
                            // Now check if we're still tracking it in our activeAudioStreams map
                            const trackedStreams = Array.from(this.activeAudioStreams.entries());
                            const trackedStream = trackedStreams.find(([id, info]) => info.track === message.url);

                            if (trackedStream) {
                                // We're tracking it but it's not in the audio player - this means it's completed
                                // Remove it from our tracking so we can play it again
                                const [streamId, info] = trackedStream;
                                logger.info(`Found URL in tracking but not in player - removing stale tracking for ${streamId}`);
                                this.activeAudioStreams.delete(streamId);
                            }

                            // Now play the track as new
                            logger.info(`Playing as new track: ${message.url} with trackIndex: ${trackIndex}`);
                            const streamId = this.audio.play(
                                message.url,
                                message.volume || 1,
                                message.balance || 0.5,
                                outputDevice,
                                message.loop || false,  // Pass loop parameter
                                trackIndex  // Pass track index to store with the stream
                            );

                            if (streamId) {
                                // Add to index mapping
                                trackIndexMap.set(trackIndex, streamId);
                                logger.info(`Started new audio stream with ID: ${streamId} for trackIndex: ${trackIndex}, loop: ${message.loop || false}`);
                            }
                        }
                        break;

                    case 'pause':
                        if (trackId) {
                            logger.info(`Processing pause/resume for track ID: ${trackId}`);
                            const stream = this.audio.audioStreams.get(trackId);

                            if (stream) {
                                if (stream.isPaused) {
                                    logger.info(`Resuming track: ${trackId}`);
                                    this.audio.resumeStream(trackId);
                                } else {
                                    logger.info(`Pausing track: ${trackId}`);
                                    this.audio.pauseStream(trackId);
                                }
                            } else {
                                logger.warn(`Track ID not found: ${trackId}`);
                                logger.info(`Available stream IDs: ${JSON.stringify(availableStreams.map(([id]) => id))}`);
                            }
                        } else if (trackIndex !== null) {
                            logger.warn(`No stream found for trackIndex: ${trackIndex}`);
                        } else {
                            // Global pause/resume toggle
                            const allPaused = Array.from(this.audio.audioStreams.values())
                                .every(stream => stream.isPaused);

                            if (allPaused) {
                                logger.info('Resuming all tracks');
                                this.audio.resume();
                            } else {
                                logger.info('Pausing all tracks');
                                this.audio.pause();
                            }
                        }
                        break;

                    case 'stop':
                        if (trackId) {
                            logger.info(`Stopping specific track: ${trackId}`);
                            const result = this.audio.stopStream(trackId);
                            if (result) {
                                // Remove from index mapping
                                for (const [index, id] of trackIndexMap.entries()) {
                                    if (id === trackId) {
                                        trackIndexMap.delete(index);
                                        break;
                                    }
                                }
                            }
                            logger.info(`Stop result: ${result}`);
                        } else if (trackIndex !== null) {
                            logger.warn(`No stream found for trackIndex: ${trackIndex}`);
                        } else {
                            // Otherwise stop all tracks
                            logger.info('Stopping all tracks');
                            this.audio.stop();
                            // Clear index mapping
                            trackIndexMap.clear();
                        }
                        break;

                    case 'loop':
                        if (trackId) {
                            const loop = message.loop === true || message.loop === 'true';
                            logger.info(`Setting loop status for track ${trackId} to ${loop}`);

                            const result = this.audio.setLoopStatus(trackId, loop);
                            if (result) {
                                logger.info(`Successfully set loop status for track ${trackId}`);
                            } else {
                                logger.warn(`Failed to set loop status: Track ID ${trackId} not found`);
                            }
                        } else if (trackIndex !== null) {
                            logger.warn(`No stream found for trackIndex: ${trackIndex}`);
                            logger.info(`Available mapping: ${JSON.stringify(Array.from(trackIndexMap.entries()))}`);
                        }
                        break;

                    case 'remove':
                        if (trackId) {
                            logger.info(`Removing track: ${trackId}`);
                            this.audio.stopStream(trackId);

                            // Remove from index mapping
                            for (const [index, id] of trackIndexMap.entries()) {
                                if (id === trackId) {
                                    trackIndexMap.delete(index);
                                    break;
                                }
                            }
                        } else if (trackIndex !== null) {
                            const streamIdToRemove = trackIndexMap.get(trackIndex);
                            if (streamIdToRemove) {
                                logger.info(`Removing track with index ${trackIndex} (stream ID: ${streamIdToRemove})`);
                                this.audio.stopStream(streamIdToRemove);
                                trackIndexMap.delete(trackIndex);
                            } else {
                                logger.warn(`No stream found for trackIndex: ${trackIndex}`);
                            }
                        }
                        break;

                    case 'volume':
                        if (trackId) {
                            // Set volume for specific track
                            logger.info(`Setting volume for track ${trackId} to: ${message.volume}`);

                            const stream = this.audio.audioStreams.get(trackId);
                            if (stream) {
                                stream.volume = message.volume;
                                this.audio.setVolume(message.volume, stream.outputDevice);
                            }
                        } else if (trackIndex !== null) {
                            // Try to find the track by index
                            const streamIdByIndex = trackIndexMap.get(trackIndex);
                            if (streamIdByIndex) {
                                const stream = this.audio.audioStreams.get(streamIdByIndex);
                                if (stream) {
                                    logger.info(`Setting volume for track index ${trackIndex} (stream ${streamIdByIndex}) to: ${message.volume}`);
                                    stream.volume = message.volume;
                                    this.audio.setVolume(message.volume, stream.outputDevice);
                                } else {
                                    logger.warn(`Stream not found for track index ${trackIndex}, falling back to global volume`);
                                    this.audio.setVolume(message.volume, outputDevice);
                                }
                            } else {
                                logger.warn(`No stream ID mapped for track index ${trackIndex}, falling back to global volume`);
                                this.audio.setVolume(message.volume, outputDevice);
                            }
                        } else {
                            // Global volume change
                            logger.info(`Setting global volume to: ${message.volume} on output device: ${outputDevice || 'default'}`);
                            this.audio.setVolume(message.volume, outputDevice);
                        }
                        break;

                    case 'setOutput':
                        // Set the default output device for future audio
                        if (message.device !== undefined) {
                            const device = parseInt(message.device);
                            logger.info(`Setting default output device to: ${device}`);
                            const result = this.audio.setDefaultOutputDevice(device);
                            logger.info(`Set default output result: ${result}`);
                        }
                        break;

                    default:
                        logger.warn(`Unknown audio command: ${message.command}`);
                }

                // Log state after processing
                const updatedStreams = Array.from(this.audio.audioStreams.entries()).map(([id, info]) => ({
                    id: id,
                    url: info.url,
                    isPaused: info.isPaused,
                    loop: info.loop,
                    trackIndex: info.trackIndex
                }));
                logger.info(`Streams after processing command: ${JSON.stringify(updatedStreams)}`);
            }
            catch (error) {
                logger.error('Error processing audio message:', error);
            }
        });

        this.mqttClient.onOutputMessage('touchscreen1-output', (message) => {
            logger.info("Received Touchscreen message: ", message);
        });
    }

    publishAudioState() {
        try {
            const state = this.audio.getState();

            // Enhanced state object with active tracks and output device info
            const tracks = Array.from(this.audio.audioStreams.entries()).map(([id, info]) => ({
                id: id,
                url: info.url,
                volume: info.volume,
                balance: info.balance,
                outputDevice: info.outputDevice,
                loop: info.loop || false  // Include loop status in state
            }));

            this.mqttClient.publishDeviceStateMessage('audio1', {
                playing: state.playing,
                paused: state.paused,
                tracks: tracks,
                volume: state.volume,
                balance: state.balance,
                defaultOutputDevice: this.audio.defaultOutputDevice,
                timestamp: Date.now()
            });
        }
        catch (error) {
            logger.error('Error publishing audio state:', error);
        }
    }

    cleanup() {
        logger.info('Starting cleanup...');
        this.mqttClient.cleanup();
        this.audio.cleanup();
        process.exit(0);
    }
}

// Create and initialize the AV control system
const avModule = new AVModule();

// Cleanup handling
process.on('SIGINT', () => avModule.cleanup());
process.on('SIGTERM', () => avModule.cleanup());
process.on('uncaughtException', (error) => {
    logger.error('Uncaught Exception:', error);
    avModule.cleanup();
});