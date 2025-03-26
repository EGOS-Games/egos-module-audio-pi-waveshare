const mqtt = require('mqtt');
const { logger } = require('./logger');
const LED = require('../components/output/led');

/*
import mqtt from 'mqtt';
import { logger } from './logger.js';
import LED from "../components/output/led.js";
*/

class MQTTClient {
    constructor(options = {}) {
        this.clientId = options.clientId || `device-${Math.random().toString(16).slice(2, 10)}`;
        this.brokerUrl = options.brokerUrl || 'mqtt://egos.local:1883';
        this.devices = options.devices || [];
        this.messageHandlers = new Map();
        this.outputHandlers = new Map();
        this.onConnect = options.onConnect || (() => {});

        if(options.ledPin) {
            this.statusLed = new LED({pin: options.ledPin});

            // Start the LED blinking
            this.statusLed.blink(500);
        }
        this.connect();
    }

    connect() {
        this.client = mqtt.connect(this.brokerUrl, {
            clientId: this.clientId,
            will: {
                topic: 'client/disconnect',
                payload: JSON.stringify({ id: this.clientId, status: 'disconnected' }),
                qos: 1,
                retain: false
            },
            keepalive: 10
        });

        this.client.on('connect', () => {
            console.log(`MQTT Connected: `, this.clientId);
            if(this.statusLed) {
                this.statusLed.stopBlink();
                this.statusLed.turnOn();
            }
            this.registerDevices();
            this.onConnect?.(this.clientId);
        });

        this.client.on('error', (error) => {
            logger.error('MQTT connection error:', error);
            if(this.statusLed)
                this.statusLed.turnOff();
        });

        this.client.on('message', (topic, message) => {
            try {
                const payload = JSON.parse(message.toString());

                // See if it's an output message
                if (topic.endsWith('/output')) {
                    const deviceId = topic.split('/')[2];
                    console.log("Got output message: ", { deviceId, payload, message: payload.toString() });
                    this.outputHandlers.get(deviceId)?.(payload);
                    return;
                }
                const handler = this.messageHandlers.get(topic);
                if (handler)
                    handler(payload);
                else {
                    console.error('Unable to find MQTT Message handler for topic: ', topic);
                }
            } catch (error) {
                logger.error('Error handling MQTT message:', error);
            }
        });
    }

    registerDevices() {
        try {
            this.client.publish('module/register', JSON.stringify(this.devices));
            this.client.subscribe(`${this.clientId}/device/+/output`, (error) => {
                if (error) {
                    logger.error('Failed to subscribe to device/output:', error);
                }
            });
        } catch (error) {
            logger.error('Error registering devices:', error);
        }
    }

    onOutputMessage(deviceId, handler) {
        this.outputHandlers.set(deviceId, handler);
    }

    onMessage(topic, handler) {
        this.messageHandlers.set(topic, handler);
    }

    publishInputMessage(deviceId, message) {
        this.publish(`${this.clientId}/device/${deviceId}/input`, message);
    }

    publishOutputErrorMessage(deviceId, message) {
        this.publish(`${this.clientId}/device/${deviceId}/output/error`, message);
    }

    publishDeviceStateMessage(deviceId, state) {
        this.publish(
            `${this.clientId}/device/${deviceId}/state`, {
                moduleId: this.clientId,
                deviceId,
                state
            });
    }

    publish(topic, message) {
        try {
            if (typeof message === 'object') {
                message = JSON.stringify(message);
            }
            this.client.publish(topic, message);
        } catch (error) {
            logger.error('Error publishing message:', error);
        }
    }

    cleanup() {
        try {
            if (this.client) {
                this.client.end(true);
                logger.info('MQTT client cleaned up successfully');
            }
            if(this.statusLed) {
                this.statusLed.cleanup();
            }
        } catch (error) {
            logger.error('Error during MQTT cleanup:', error);
        }
    }
}

module.exports = MQTTClient;
