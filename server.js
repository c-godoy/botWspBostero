// server.js
const express = require('express');
const twilio = require('twilio');
const { Pool } = require('pg');
const path = require('path');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
require('dotenv').config();

const app = express();

// Middleware de seguridad
app.use(helmet({
    contentSecurityPolicy: false // Para permitir inline styles en admin (si sirves HTML)
}));
app.use(cors());
app.use(morgan('combined'));
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

// Configuración de Twilio
const client = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);

// Configuración de base de datos PostgreSQL
const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false,
    max: 20,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 2000,
});

// Health check endpoint
app.get('/health', (req, res) => {
    res.status(200).json({ 
        status: 'OK', 
        timestamp: new Date().toISOString(),
        environment: process.env.NODE_ENV 
    });
});

// ---------- Inicialización de BD ----------
async function initializeDatabase() {
    const client = await pool.connect();
    try {
        console.log('Conectando a la base de datos...');
        
        // Tabla de categorías
        await client.query(`
            CREATE TABLE IF NOT EXISTS categorias (
                id SERIAL PRIMARY KEY,
                nombre VARCHAR(255) NOT NULL UNIQUE,
                monto_cuota DECIMAL(10,2) NOT NULL,
                descripcion TEXT,
                activa BOOLEAN DEFAULT TRUE,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `);

        // Tabla de socios
        await client.query(`
            CREATE TABLE IF NOT EXISTS socios (
                id SERIAL PRIMARY KEY,
                numero_socio VARCHAR(50) UNIQUE NOT NULL,
                nombre VARCHAR(255) NOT NULL,
                apellido VARCHAR(255) NOT NULL,
                telefono VARCHAR(20) UNIQUE NOT NULL,
                email VARCHAR(255),
                categoria_id INTEGER REFERENCES categorias(id),
                activo BOOLEAN DEFAULT TRUE,
                fecha_ingreso TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                notas TEXT
            )
        `);

        // Tabla de pagos
        await client.query(`
            CREATE TABLE IF NOT EXISTS pagos (
                id SERIAL PRIMARY KEY,
                socio_id INTEGER NOT NULL REFERENCES socios(id),
                monto DECIMAL(10,2) NOT NULL DEFAULT 0,
                fecha_pago TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                mes_correspondiente VARCHAR(7) NOT NULL,
                metodo_pago VARCHAR(100),
                numero_comprobante VARCHAR(100),
                observaciones TEXT,
                verificado BOOLEAN DEFAULT FALSE
            )
        `);

        // Tabla de conversaciones
        await client.query(`
            CREATE TABLE IF NOT EXISTS conversaciones (
                id SERIAL PRIMARY KEY,
                telefono VARCHAR(20) NOT NULL UNIQUE,
                estado VARCHAR(50) DEFAULT 'inicial',
                data TEXT,
                ultimo_mensaje TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `);

        // Tabla de solicitudes (para prórrogas y consultas)
        await client.query(`
            CREATE TABLE IF NOT EXISTS solicitudes (
                id SERIAL PRIMARY KEY,
                socio_id INTEGER NOT NULL REFERENCES socios(id),
                tipo VARCHAR(50) NOT NULL, -- 'prorroga', 'consulta', 'pago'
                mensaje TEXT NOT NULL,
                estado VARCHAR(50) DEFAULT 'pendiente', -- 'pendiente', 'procesada', 'resuelta'
                fecha_solicitud TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                fecha_respuesta TIMESTAMP,
                respuesta TEXT
            )
        `);

        // Crear índices
        await client.query(`
            CREATE INDEX IF NOT EXISTS idx_telefono ON conversaciones (telefono);
            CREATE INDEX IF NOT EXISTS idx_socio_id ON pagos (socio_id);
            CREATE INDEX IF NOT EXISTS idx_mes_correspondiente ON pagos (mes_correspondiente);
            CREATE INDEX IF NOT EXISTS idx_solicitudes_socio ON solicitudes (socio_id);
            CREATE INDEX IF NOT EXISTS idx_solicitudes_estado ON solicitudes (estado);
        `);

        // Insertar categorías por defecto
        await client.query(`
            INSERT INTO categorias (nombre, monto_cuota, descripcion) VALUES 
            ('Socio Activo', 5000.00, 'Socio con todos los beneficios'),
            ('Socio Adherente', 3000.00, 'Socio con beneficios limitados'),
            ('Socio Honorario', 0.00, 'Socio exento de cuota')
            ON CONFLICT (nombre) DO NOTHING
        `);

        console.log('✅ Base de datos PostgreSQL inicializada correctamente');
    } catch (error) {
        console.error('❌ Error inicializando base de datos:', error);
        throw error;
    } finally {
        client.release();
    }
}

// ---------- Estados del bot ----------
const ESTADOS = {
    INICIAL: 'inicial',
    ESPERANDO_COMPROBANTE: 'esperando_comprobante',
    SOLICITANDO_PRORROGA: 'solicitando_prorroga',
    CONSULTANDO_DEUDA: 'consultando_deuda'
};

// ---------- Helpers de BD ----------
async function getSocioPorTelefono(telefono) {
    const client = await pool.connect();
    try {
        const query = `
            SELECT s.*, c.nombre as categoria_nombre, c.monto_cuota
            FROM socios s
            LEFT JOIN categorias c ON s.categoria_id = c.id
            WHERE s.telefono = $1 AND s.activo = true
        `;
        const result = await client.query(query, [telefono]);
        return result.rows[0];
    } finally {
        client.release();
    }
}

async function getSocioPorId(socioId) {
    const client = await pool.connect();
    try {
        const query = `
            SELECT s.*, c.nombre as categoria_nombre, c.monto_cuota
            FROM socios s
            LEFT JOIN categorias c ON s.categoria_id = c.id
            WHERE s.id = $1 AND s.activo = true
        `;
        const result = await client.query(query, [socioId]);
        return result.rows[0];
    } finally {
        client.release();
    }
}

async function getDeudaPendiente(socioId) {
    const client = await pool.connect();
    try {
        const query = `
            WITH meses_requeridos AS (
                SELECT 
                    TO_CHAR(DATE_TRUNC('month', CURRENT_DATE - INTERVAL '1 month' * generate_series), 'YYYY-MM') as mes
                FROM generate_series(0, 11) 
                WHERE DATE_TRUNC('month', CURRENT_DATE - INTERVAL '1 month' * generate_series) >= 
                      DATE_TRUNC('month', (SELECT fecha_ingreso FROM socios WHERE id = $1))
            )
            SELECT 
                mr.mes,
                CASE WHEN p.mes_correspondiente IS NULL THEN 'pendiente' ELSE 'pagado' END as estado,
                s.numero_socio,
                c.monto_cuota
            FROM meses_requeridos mr
            LEFT JOIN pagos p ON p.mes_correspondiente = mr.mes AND p.socio_id = $1 AND p.verificado = true
            LEFT JOIN socios s ON s.id = $1
            LEFT JOIN categorias c ON s.categoria_id = c.id
            ORDER BY mr.mes DESC
        `;
        const result = await client.query(query, [socioId]);
        return result.rows;
    } finally {
        client.release();
    }
}

async function actualizarEstadoConversacion(telefono, estado, data = null) {
    const client = await pool.connect();
    try {
        const query = `
            INSERT INTO conversaciones (telefono, estado, data, ultimo_mensaje)
            VALUES ($1, $2, $3, CURRENT_TIMESTAMP)
            ON CONFLICT (telefono) DO UPDATE SET
                estado = EXCLUDED.estado,
                data = EXCLUDED.data,
                ultimo_mensaje = EXCLUDED.ultimo_mensaje
        `;
        await client.query(query, [telefono, estado, data ? JSON.stringify(data) : null]);
    } finally {
        client.release();
    }
}

async function getEstadoConversacion(telefono) {
    const client = await pool.connect();
    try {
        const query = `SELECT * FROM conversaciones WHERE telefono = $1`;
        const result = await client.query(query, [telefono]);
        return result.rows[0] || { estado: ESTADOS.INICIAL, data: null };
    } finally {
        client.release();
    }
}

async function registrarSolicitud(socioId, tipo, mensaje) {
    const client = await pool.connect();
    try {
        const query = `
            INSERT INTO solicitudes (socio_id, tipo, mensaje)
            VALUES ($1, $2, $3)
            RETURNING id
        `;
        const result = await client.query(query, [socioId, tipo, mensaje]);
        return result.rows[0].id;
    } finally {
        client.release();
    }
}

// ---------- Mensajes / UI del bot ----------
function generarMenuPrincipal(socio, deudaPendiente) {
    const mesesPendientes = deudaPendiente.filter(d => d.estado === 'pendiente').length;
    const totalDeuda = mesesPendientes * (socio.monto_cuota || 0);

    let mensaje = `🏛️ *${process.env.ASSOCIATION_NAME || 'Los Bosteros de Santa Fe'}*\n\n`;
    mensaje += `Hola *${socio.nombre} ${socio.apellido}*\n`;
    mensaje += `Socio N° ${socio.numero_socio}\n`;
    mensaje += `Categoría: ${socio.categoria_nombre}\n\n`;

    if (mesesPendientes > 0) {
        mensaje += `⚠️ Tienes *${mesesPendientes} mes(es)* pendiente(s)\n`;
        mensaje += `💰 Total adeudado: $${Number(totalDeuda).toLocaleString('es-AR')}\n\n`;
    } else {
        mensaje += `✅ ¡Estás al día con tus pagos!\n\n`;
    }

    mensaje += `¿Qué deseas hacer?\n\n`;
    mensaje += `1️⃣ Ya pagué - enviar comprobante\n`;
    mensaje += `2️⃣ Ver detalle de mi cuenta\n`;
    mensaje += `3️⃣ Solicitar prórroga\n`;
    mensaje += `4️⃣ Métodos de pago\n`;
    mensaje += `5️⃣ Hablar con administración\n\n`;
    mensaje += `Responde con el número de la opción.`;

    return mensaje;
}

// ---------- Webhook de Twilio ----------
app.post('/webhook', async (req, res) => {
    try {
        const { Body: mensaje, From: telefono } = req.body;
        const numeroLimpio = (telefono || '').replace('whatsapp:', '');

        console.log(`📱 Mensaje recibido de ${numeroLimpio}: ${mensaje}`);

        // Obtener socio
        const socio = await getSocioPorTelefono(numeroLimpio);
        if (!socio) {
            await enviarMensaje(telefono,
                `❌ No encontré tu número en nuestra base de socios.\n\n` +
                `Por favor contacta a administración:\n` +
                `📞 ${process.env.CONTACT_PHONE || '-'}\n` +
                `📧 ${process.env.CONTACT_EMAIL || '-'}`
            );
            return res.status(200).send();
        }

        // Obtener estado de conversación
        const conversacion = await getEstadoConversacion(numeroLimpio);

        // Procesar mensaje según estado
        switch (conversacion.estado) {
            case ESTADOS.INICIAL:
                await manejarMenuPrincipal(socio, telefono, mensaje);
                break;
            case ESTADOS.ESPERANDO_COMPROBANTE:
                await manejarComprobante(socio, telefono, mensaje);
                break;
            case ESTADOS.SOLICITANDO_PRORROGA:
                await manejarSolicitudProrroga(socio, telefono, mensaje);
                break;
            default:
                await manejarMenuPrincipal(socio, telefono, mensaje);
        }

        res.status(200).send();
    } catch (error) {
        console.error('❌ Error en webhook:', error);
        res.status(500).json({ error: 'Error interno del servidor' });
    }
});

async function manejarMenuPrincipal(socio, telefono, mensaje) {
    const deudaPendiente = await getDeudaPendiente(socio.id);
    const numeroLimpio = telefono.replace('whatsapp:', '');

    switch ((mensaje || '').trim()) {
        case '1':
            await actualizarEstadoConversacion(numeroLimpio, ESTADOS.ESPERANDO_COMPROBANTE);
            await enviarMensaje(telefono,
                '📄 *Registro de Pago*\n\n' +
                'Por favor envía:\n\n' +
                '1. Foto del comprobante de pago (si corresponde)\n' +
                '2. Número de transacción (si aplica)\n' +
                '3. Mes al que corresponde el pago (formato YYYY-MM)\n\n' +
                'Ejemplo: "Pago de 2024-03, Transfer. N° 123456"'
            );
            break;

        case '2':
            await mostrarDetalleDeuda(socio, telefono, deudaPendiente);
            break;

        case '3':
            await actualizarEstadoConversacion(numeroLimpio, ESTADOS.SOLICITANDO_PRORROGA);
            await enviarMensaje(telefono,
                '⏰ *Solicitud de Prórroga*\n\n' +
                'Explícanos brevemente tu situación y hasta qué fecha necesitas la prórroga.\n\n' +
                'Tu solicitud será revisada por administración en las próximas 24-48 horas.'
            );
            break;

        case '4':
            await mostrarMetodosPago(telefono);
            break;

        case '5':
            await enviarMensaje(telefono,
                `💬 *Contacto con Administración*\n\n` +
                `📞 Teléfono: ${process.env.CONTACT_PHONE || '-'}\n` +
                `📧 Email: ${process.env.CONTACT_EMAIL || '-'}\n` +
                `🕘 Horario: ${process.env.OFFICE_HOURS || '-'}\n\n` +
                `También puedes escribir aquí tu consulta y la reenviaremos al equipo administrativo.`
            );
            break;

        default:
            const menuPrincipal = generarMenuPrincipal(socio, deudaPendiente);
            await enviarMensaje(telefono, menuPrincipal);
            await actualizarEstadoConversacion(numeroLimpio, ESTADOS.INICIAL);
    }
}

async function mostrarDetalleDeuda(socio, telefono, deudaPendiente = []) {
    try {
        if (!deudaPendiente.length) deudaPendiente = await getDeudaPendiente(socio.id);

        let mensaje = `📊 *Detalle de tu Cuenta*\n\n`;
        mensaje += `Socio: ${socio.nombre} ${socio.apellido}\n`;
        mensaje += `N° Socio: ${socio.numero_socio}\n`;
        mensaje += `Cuota mensual: $${Number(socio.monto_cuota || 0).toLocaleString('es-AR')}\n\n`;

        const pendientes = deudaPendiente.filter(d => d.estado === 'pendiente');
        const pagados = deudaPendiente.filter(d => d.estado === 'pagado').slice(0, 3);

        if (pendientes.length > 0) {
            mensaje += `⚠️ *Meses Pendientes:*\n`;
            pendientes.forEach(d => {
                mensaje += `• ${d.mes} — $${Number(d.monto_cuota || 0).toLocaleString('es-AR')}\n`;
            });
            const total = pendientes.reduce((acc, d) => acc + Number(d.monto_cuota || 0), 0);
            mensaje += `\n💰 Total adeudado: *$${total.toLocaleString('es-AR')}*\n\n`;
        } else {
            mensaje += `✅ No tienes deuda pendiente.\n\n`;
        }

        if (pagados.length > 0) {
            mensaje += `🧾 *Últimos pagos registrados:*\n`;
            pagados.forEach(d => {
                mensaje += `• ${d.mes} — Pagado\n`;
            });
            mensaje += `\n`;
        }

        mensaje += `Puedes responder:\n`;
        mensaje += `1️⃣ Para enviar comprobante\n`;
        mensaje += `3️⃣ Para solicitar prórroga\n`;
        mensaje += `4️⃣ Para ver métodos de pago`;

        await enviarMensaje(telefono, mensaje);
    } catch (e) {
        console.error('Error en mostrarDetalleDeuda:', e);
        await enviarMensaje(telefono, '❌ Ocurrió un error al obtener el detalle. Intenta nuevamente más tarde.');
    }
}

async function mostrarMetodosPago(telefono) {
    const info =
        process.env.PAYMENT_INFO ||
        (
            `💳 *Métodos de Pago*\n\n` +
            `1) Transferencia Bancaria\n` +
            `• Banco: ${process.env.BANK_NAME || '—'}\n` +
            `• Alias: ${process.env.BANK_ALIAS || '—'}\n` +
            `• CBU: ${process.env.BANK_CBU || '—'}\n` +
            `• Titular: ${process.env.BANK_OWNER || '—'}\n\n` +
            `2) Mercado Pago\n` +
            `• CVU: ${process.env.MP_CVU || '—'}\n` +
            `• Alias: ${process.env.MP_ALIAS || '—'}\n\n` +
            `📌 Recuerda enviar el comprobante y el mes al que corresponde (YYYY-MM).`
        );
    await enviarMensaje(telefono, info);
}

// Registra un "comprobante" como pago NO verificado para revisión manual
async function manejarComprobante(socio, telefono, mensaje) {
    const numeroLimpio = telefono.replace('whatsapp:', '');
    try {
        // Intento simple de extracción de mes en formato YYYY-MM del texto
        const matchMes = (mensaje || '').match(/\b(20\d{2})-(0[1-9]|1[0-2])\b/);
        const mes_correspondiente = matchMes ? matchMes[0] : new Date().toISOString().slice(0, 7);

        // Intento simple de extraer número de operación
        const matchNro = (mensaje || '').match(/(N[°º]\s*|#\s*)([A-Za-z0-9\-]+)/i);
        const numero_comprobante = matchNro ? matchNro[2] : null;

        // Inserta pago con monto 0 y verificado = false (revisión manual)
        const client = await pool.connect();
        try {
            await client.query(
                `INSERT INTO pagos (socio_id, monto, mes_correspondiente, metodo_pago, numero_comprobante, observaciones, verificado)
                 VALUES ($1, $2, $3, $4, $5, $6, false)`,
                [socio.id, 0, mes_correspondiente, 'whatsapp', numero_comprobante, (mensaje || '').trim()]
            );
        } finally {
            client.release();
        }

        await enviarMensaje(telefono,
            `✅ *Comprobante recibido*\n\n` +
            `Mes: ${mes_correspondiente}\n` +
            `N°/Ref: ${numero_comprobante || '—'}\n\n` +
            `El equipo de administración lo revisará y, si corresponde, lo validará.`
        );

        // Vuelve al estado inicial
        await actualizarEstadoConversacion(numeroLimpio, ESTADOS.INICIAL);
        // Ofrece menú otra vez
        const deuda = await getDeudaPendiente(socio.id);
        await enviarMensaje(telefono, generarMenuPrincipal(socio, deuda));
    } catch (e) {
        console.error('Error en manejarComprobante:', e);
        await enviarMensaje(telefono, '❌ No pudimos registrar el comprobante. Intenta nuevamente más tarde.');
    }
}

async function manejarSolicitudProrroga(socio, telefono, mensaje) {
    const numeroLimpio = telefono.replace('whatsapp:', '');
    try {
        const solicitudId = await registrarSolicitud(socio.id, 'prorroga', (mensaje || '').trim());

        await enviarMensaje(telefono,
            `📝 *Solicitud recibida*\n\n` +
            `ID: ${solicitudId}\n` +
            `Gracias por contarnos tu situación. El equipo administrativo te responderá a la brevedad.`
        );

        // Vuelve al estado inicial
        await actualizarEstadoConversacion(numeroLimpio, ESTADOS.INICIAL);
        const deuda = await getDeudaPendiente(socio.id);
        await enviarMensaje(telefono, generarMenuPrincipal(socio, deuda));
    } catch (e) {
        console.error('Error en manejarSolicitudProrroga:', e);
        await enviarMensaje(telefono, '❌ No pudimos registrar la solicitud. Intenta nuevamente.');
    }
}

// ---------- Envío de mensajes con Twilio ----------
async function enviarMensaje(to, body) {
    try {
        if (!to) throw new Error('Número destino vacío');
        const from = `whatsapp:${process.env.TWILIO_WHATSAPP_NUMBER}`;
        const toFormatted = to.startsWith('whatsapp:') ? to : `whatsapp:${to}`;

        await client.messages.create({
            from,
            to: toFormatted,
            body
        });
    } catch (e) {
        console.error('Error enviando mensaje de WhatsApp:', e);
    }
}

// ---------- Arranque del servidor ----------
(async () => {
    try {
        await initializeDatabase();
        const PORT = process.env.PORT || 3000;
        app.listen(PORT, () => {
            console.log(`🚀 Servidor escuchando en http://localhost:${PORT}`);
        });
    } catch (e) {
        console.error('No se pudo iniciar la app:', e);
        process.exit(1);
    }
})();
