const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const jwt = require('jsonwebtoken'); 
const bcrypt = require('bcryptjs');  
const loki = require('lokijs'); 

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

const ORS_API_KEY = "eyJvcmciOiI1YjNjZTM1OTc4NTExMTAwMDFjZjYyNDgiLCJpZCI6ImFiYmU3OTM4NDczZTRlNTE5MjI4MDgwYTJlNDViZmEwIiwiaCI6Im11cm11cjY0In0=";
const JWT_SECRET = "ambualert_ultra_secure_secret_key_2026";

// ════════════════════════════════════════════════
//  IN-MEMORY SIMULATED DATABASE ENGINE
// ════════════════════════════════════════════════
const db = new loki('AmbuAlert.db');
const User = db.addCollection('users');
const Trip = db.addCollection('trips');

console.log('✅ Connected to Simulated Local Database successfully.');

// Secure Account Seeding via Bcrypt hashes
async function seedAccounts() {
    try {
        const hashedAdmin = await bcrypt.hash('admin123', 10);
        const hashedAmbu  = await bcrypt.hash('ambu123', 10);
        const hashedDrive = await bcrypt.hash('drive123', 10);

        User.insert([
            { username: 'admin',     password: hashedAdmin, role: 'admin' },
            { username: 'ambulance', password: hashedAmbu,  role: 'ambulance' },
            { username: 'driver1',   password: hashedDrive, role: 'driver' }
        ]);
        console.log('📦 Local Database seeded with securely hashed accounts.');
    } catch (err) {
        console.error('❌ Error seeding database accounts:', err);
    }
}
seedAccounts();

// ════════════════════════════════════════════════
//  SOCKET.IO MIDDLEWARE SECURITY GATES
// ════════════════════════════════════════════════
io.use((socket, next) => {
    const token = socket.handshake.auth.token;
    if (!token) return next();
    
    jwt.verify(token, JWT_SECRET, (err, decoded) => {
        if (err) return next(new Error('Authentication token invalid or expired.'));
        socket.decodedUser = decoded; 
        next();
    });
});

// ════════════════════════════════════════════════
//  REAL-TIME EVENT HANDLERS
// ════════════════════════════════════════════════
let ambulanceData = null;
let currentActiveTripId = null;

io.on('connection', (socket) => {
    console.log('A user connected:', socket.id);

    socket.on('authenticate-user', async (credentials) => {
        try {
            const user = User.findOne({ username: credentials.username, role: credentials.role });
            if (!user) {
                socket.emit('auth-failure', 'Account credentials matched no database signature.');
                return;
            }

            const match = await bcrypt.compare(credentials.password, user.password);
            if (match) {
                const token = jwt.sign(
                    { id: user.$loki, username: user.username, role: user.role },
                    JWT_SECRET,
                    { expiresIn: '24h' }
                );
                socket.emit('auth-success', { username: user.username, role: user.role, token });
            } else {
                socket.emit('auth-failure', 'Invalid password match.');
            }
        } catch (err) {
            socket.emit('auth-error', 'Internal server encryption exception.');
        }
    });

    if (ambulanceData) {
        socket.emit('ambulance-update', ambulanceData);
    }

    socket.on('request-real-route', async (payload) => {
        console.log('Geocoding destination name request:', JSON.stringify(payload.destinationName));
        
        // STRICT GATEKEEPER REMOVED FOR UNINTERRUPTED TESTING AND SIMULATION MODE

        try {
            const geocodeUrl = `https://api.openrouteservice.org/geocode/search?api_key=${ORS_API_KEY}&text=${encodeURIComponent(payload.destinationName)}&boundary.rect.min_lon=77.30&boundary.rect.min_lat=23.15&boundary.rect.max_lon=77.60&boundary.rect.max_lat=23.35&size=1`;
            const geocodeResponse = await fetch(geocodeUrl);
            const geocodeData = await geocodeResponse.json();

            if (!geocodeData.features || geocodeData.features.length === 0) {
                socket.emit('route-error', "Location not found inside Bhopal map boundaries.");
                return;
            }

            const targetLngLat = geocodeData.features[0].geometry.coordinates;
            console.log(`Geocoding successful! Target Coordinates: ${targetLngLat.join(',')}`);

            const directionsUrl = `https://api.openrouteservice.org/v2/directions/driving-car?api_key=${ORS_API_KEY}&start=${payload.start.join(',')}&end=${targetLngLat.join(',')}`;
            const directionsResponse = await fetch(directionsUrl);
            const routeData = await directionsResponse.json();

            if (routeData.features && routeData.features.length > 0) {
                const streetCoordinates = routeData.features[0].geometry.coordinates;
                console.log(`Generated real street path containing ${streetCoordinates.length} nodes.`);
                
                const currentUsername = (socket.decodedUser && socket.decodedUser.username) ? socket.decodedUser.username : 'ambulance';
                
                const newTrip = Trip.insert({
                    operatorId: currentUsername,
                    destination: payload.destinationName,
                    startPoint: payload.start,
                    routeTrack: [payload.start],
                    status: 'ACTIVE'
                });
                currentActiveTripId = newTrip.$loki;

                socket.emit('delivery-real-route', streetCoordinates);
            } else {
                socket.emit('route-error', "Failed to resolve drivable network route nodes.");
            }
        } catch (error) {
            socket.emit('route-error', "Internal engine mapping exception.");
        }
    });

    socket.on('ambulance-location', (data) => {
        ambulanceData = data;
        console.log('Ambulance live update:', data);
        socket.broadcast.emit('ambulance-update', data);

        if (currentActiveTripId) {
            const activeTrip = Trip.get(currentActiveTripId);
            if (activeTrip) {
                activeTrip.routeTrack.push([data.lng, data.lat]);
                Trip.update(activeTrip);
            }
        }
    });

    socket.on('emergency-stop', () => {
        ambulanceData = null;
        if (currentActiveTripId) {
            const activeTrip = Trip.get(currentActiveTripId);
            if (activeTrip) {
                activeTrip.status = 'COMPLETED';
                Trip.update(activeTrip);
            }
            currentActiveTripId = null;
        }
        io.emit('emergency-stopped');
    });

    socket.on('disconnect', () => {
        console.log('User disconnected:', socket.id);
    });
});

server.listen(3000, () => {
    console.log('AmbuAlert server running at http://localhost:3000');
});