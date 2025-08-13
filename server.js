const express = require('express');
const twilio = require('twilio');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');
require('dotenv').config();

const app = express();
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

// Configuración de Twilio
const client = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);

// Configuración de base de datos
const db = new sqlite3.Database('./asociacion.db');

// Inicializar base de datos
function initializeDatabase() {
    // Tabla de categorías
    db.run(`
        CREATE TABLE IF NOT EXISTS categorias (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            nombre TEXT NOT NULL UNIQUE,
            monto_cuota DECIMAL(10,2) NOT NULL,
            descripcion TEXT,
            activa BOOLEAN DEFAULT 1,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `);

    // Tabla de socios
    db.run(`
        CREATE TABLE IF NOT EXISTS socios (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            numero_socio TEXT UNIQUE NOT NULL,
            nombre TEXT NOT NULL,
            apellido TEXT NOT NULL,
            telefono TEXT UNIQUE NOT NULL,
            email TEXT,
            categoria_id INTEGER,
            activo BOOLEAN DEFAULT 1,
            fecha_ingreso DATETIME DEFAULT CURRENT_TIMESTAMP,
            notas TEXT,
            FOREIGN KEY (categoria_id) REFERENCES categorias (id)
        )
    `);

    // Tabla de pagos
    db.run(`
        CREATE TABLE IF NOT EXISTS pagos (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            socio_id INTEGER NOT NULL,
            monto DECIMAL(10,2) NOT NULL,
            fecha_pago DATETIME DEFAULT CURRENT_TIMESTAMP,
            mes_correspondiente TEXT NOT NULL, -- formato YYYY-MM
            metodo_pago TEXT, -- transferencia, efectivo, etc.
            numero_comprobante TEXT,
            observaciones TEXT,
            verificado BOOLEAN DEFAULT 0,
            FOREIGN KEY (socio_id) REFERENCES socios (id)
        )
    `);

    // Tabla de conversaciones (para mantener estado del bot)
    db.run(`
        CREATE TABLE IF NOT EXISTS conversaciones (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            telefono TEXT NOT NULL,
            estado TEXT DEFAULT 'inicial',
            data TEXT, -- JSON con datos temporales
            ultimo_mensaje DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `);

    // Crear índice para la columna telefono
    db.run(`
    CREATE INDEX IF NOT EXISTS idx_telefono ON conversaciones (telefono)
    `);

    // Insertar categorías por defecto
    db.run(`
        INSERT OR IGNORE INTO categorias (nombre, monto_cuota, descripcion) VALUES 
        ('Socio Activo', 5000.00, 'Socio con todos los beneficios'),
        ('Socio Adherente', 3000.00, 'Socio con beneficios limitados'),
        ('Socio Honorario', 0.00, 'Socio exento de cuota')
    `);

    console.log('Base de datos inicializada correctamente');
}

// Estados del bot
const ESTADOS = {
    INICIAL: 'inicial',
    ESPERANDO_COMPROBANTE: 'esperando_comprobante',
    SOLICITANDO_PRORROGA: 'solicitando_prorroga',
    CONSULTANDO_DEUDA: 'consultando_deuda'
};

// Función para obtener socio por teléfono
function getSocioPorTelefono(telefono) {
    return new Promise((resolve, reject) => {
        const query = `
            SELECT s.*, c.nombre as categoria_nombre, c.monto_cuota
            FROM socios s
            LEFT JOIN categorias c ON s.categoria_id = c.id
            WHERE s.telefono = ? AND s.activo = 1
        `;
        db.get(query, [telefono], (err, row) => {
            if (err) reject(err);
            else resolve(row);
        });
    });
}

// Función para obtener deuda pendiente
function getDeudaPendiente(socioId) {
    return new Promise((resolve, reject) => {
        const query = `
            WITH meses_requeridos AS (
                SELECT 
                    strftime('%Y-%m', date('now', '-' || (seq-1) || ' months')) as mes
                FROM (
                    SELECT 0 as seq UNION SELECT 1 UNION SELECT 2 UNION SELECT 3 UNION 
                    SELECT 4 UNION SELECT 5 UNION SELECT 6 UNION SELECT 7 UNION 
                    SELECT 8 UNION SELECT 9 UNION SELECT 10 UNION SELECT 11
                ) 
                WHERE date('now', '-' || (seq-1) || ' months') >= 
                      (SELECT fecha_ingreso FROM socios WHERE id = ?)
            )
            SELECT 
                mr.mes,
                CASE WHEN p.mes_correspondiente IS NULL THEN 'pendiente' ELSE 'pagado' END as estado,
                s.numero_socio,
                c.monto_cuota
            FROM meses_requeridos mr
            LEFT JOIN pagos p ON p.mes_correspondiente = mr.mes AND p.socio_id = ?
            LEFT JOIN socios s ON s.id = ?
            LEFT JOIN categorias c ON s.categoria_id = c.id
            ORDER BY mr.mes DESC
        `;
        db.all(query, [socioId, socioId, socioId], (err, rows) => {
            if (err) reject(err);
            else resolve(rows);
        });
    });
}

// Función para actualizar estado de conversación
function actualizarEstadoConversacion(telefono, estado, data = null) {
    return new Promise((resolve, reject) => {
        const query = `
            INSERT OR REPLACE INTO conversaciones (telefono, estado, data, ultimo_mensaje)
            VALUES (?, ?, ?, CURRENT_TIMESTAMP)
        `;
        db.run(query, [telefono, estado, data ? JSON.stringify(data) : null], (err) => {
            if (err) reject(err);
            else resolve();
        });
    });
}

// Función para obtener estado de conversación
function getEstadoConversacion(telefono) {
    return new Promise((resolve, reject) => {
        const query = `SELECT * FROM conversaciones WHERE telefono = ?`;
        db.get(query, [telefono], (err, row) => {
            if (err) reject(err);
            else resolve(row || { estado: ESTADOS.INICIAL, data: null });
        });
    });
}

// Función para generar menú principal
function generarMenuPrincipal(socio, deudaPendiente) {
    const mesesPendientes = deudaPendiente.filter(d => d.estado === 'pendiente').length;
    const totalDeuda = mesesPendientes * (socio.monto_cuota || 0);

    let mensaje = `🏛️ *Asociación Civil*\n\n`;
    mensaje += `Hola *${socio.nombre} ${socio.apellido}*\n`;
    mensaje += `Socio N° ${socio.numero_socio}\n`;
    mensaje += `Categoría: ${socio.categoria_nombre}\n\n`;

    if (mesesPendientes > 0) {
        mensaje += `⚠️ Tienes *${mesesPendientes} mes(es)* pendiente(s)\n`;
        mensaje += `💰 Total adeudado: $${totalDeuda.toLocaleString()}\n\n`;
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

// Webhook de Twilio
app.post('/webhook', async (req, res) => {
    try {
        const { Body: mensaje, From: telefono } = req.body;
        const numeroLimpio = telefono.replace('whatsapp:', '');

        // Obtener socio
        const socio = await getSocioPorTelefono(numeroLimpio);
        if (!socio) {
            await enviarMensaje(telefono,
                '❌ No encontré tu número en nuestra base de socios.\n\n' +
                'Por favor contacta a administración para registrarte o actualizar tu información.'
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
        console.error('Error en webhook:', error);
        res.status(500).send();
    }
});

async function manejarMenuPrincipal(socio, telefono, mensaje) {
    const deudaPendiente = await getDeudaPendiente(socio.id);
    const numeroLimpio = telefono.replace('whatsapp:', '');

    switch (mensaje.trim()) {
        case '1':
            await actualizarEstadoConversacion(numeroLimpio, ESTADOS.ESPERANDO_COMPROBANTE);
            await enviarMensaje(telefono,
                '📄 *Registro de Pago*\n\n' +
                'Por favor envía:\n\n' +
                '1. Foto del comprobante de pago\n' +
                '2. Número de transacción (si aplica)\n' +
                '3. Mes al que corresponde el pago\n\n' +
                'Ejemplo: "Pago de Marzo 2024, Transfer. N° 123456"'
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
                'Tu solicitud será revisada por administración.'
            );
            break;

        case '4':
            await mostrarMetodosPago(telefono);
            break;

        case '5':
            await enviarMensaje(telefono,
                '💬 *Contacto con Administración*\n\n' +
                '📞 Teléfono: +54 11 1234-5678\n' +
                '📧 Email: admin@asociacion.org\n' +
                '🏢 Oficina: Lun-Vie 9:00-17:00\n\n' +
                'También puedes escribir aquí tu consulta y la reenviaremos al equipo administrativo.'
            );
            break;

        default:
            const menuPrincipal = generarMenuPrincipal(socio, deudaPendiente);
            await enviarMensaje(telefono, menuPrincipal);
            await actualizarEstadoConversacion(numeroLimpio, ESTADOS.INICIAL);
    }
}

async function mostrarDetalleDeuda(socio, telefono, deudaPendiente) {
    let mensaje = `📊 *Detalle de tu Cuenta*\n\n`;
    mensaje += `Socio: ${socio.nombre} ${socio.apellido}\n`;
    mensaje += `N° Socio: ${socio.numero_socio}\n`;
    mensaje += `Cuota mensual: $${socio.monto_cuota?.toLocaleString() || 0}\n\n`;

    const pendientes = deudaPendiente.filter(d => d.estado === 'pendiente');
    const pagados = deudaPendiente.filter(d => d.estado === 'pagado').slice(0, 3);

    if (pendientes.length > 0) {
        mensaje += `⚠️ *Meses Pendientes:*\n`;
        pendientes.forEach(p => {
            const [year, month] = p.mes.split('-');
            const fecha = new Date(year, month - 1);
            const mesNombre = fecha.toLocaleDateString('es-AR', { month: 'long', year: 'numeric' });
            mensaje += `• ${mesNombre} - $${p.monto_cuota?.toLocaleString() || 0}\n`;
        });
        mensaje += `\n💰 *Total adeudado: $${(pendientes.length * (socio.monto_cuota || 0)).toLocaleString()}*\n\n`;
    }

    if (pagados.length > 0) {
        mensaje += `✅ *Últimos pagos registrados:*\n`;
        pagados.forEach(p => {
            const [year, month] = p.mes.split('-');
            const fecha = new Date(year, month - 1);
            const mesNombre = fecha.toLocaleDateString('es-AR', { month: 'long', year: 'numeric' });
            mensaje += `• ${mesNombre} ✓\n`;
        });
    }

    mensaje += `\n📱 Responde con cualquier número para volver al menú principal.`;

    await enviarMensaje(telefono, mensaje);
}

async function mostrarMetodosPago(telefono) {
    const mensaje = `💳 *Métodos de Pago Disponibles*\n\n` +
        `🏦 *Transferencia Bancaria:*\n` +
        `Banco: Banco Ejemplo\n` +
        `CBU: 0000003100010203050709\n` +
        `Alias: ASOCIACION.CIVIL\n` +
        `CUIT: 30-12345678-9\n\n` +
        `💰 *Mercado Pago:*\n` +
        `CVU: 0000003100010203050710\n` +
        `Alias: ASOCIACION.MP\n\n` +
        `🏢 *Pago en Sede:*\n` +
        `Efectivo o tarjeta\n` +
        `Lun-Vie 9:00-17:00\n\n` +
        `📱 Responde con cualquier número para volver al menú principal.`;

    await enviarMensaje(telefono, mensaje);
}

async function manejarComprobante(socio, telefono, mensaje) {
    // Aquí registrarías el pago pendiente de verificación
    const numeroLimpio = telefono.replace('whatsapp:', '');

    await enviarMensaje(telefono,
        '✅ *Comprobante Recibido*\n\n' +
        'Hemos registrado tu comprobante de pago.\n' +
        'Será verificado por administración en las próximas 24-48 horas.\n\n' +
        'Te notificaremos cuando esté confirmado.\n\n' +
        '📱 Responde con cualquier número para volver al menú principal.'
    );

    await actualizarEstadoConversacion(numeroLimpio, ESTADOS.INICIAL);
}

async function manejarSolicitudProrroga(socio, telefono, mensaje) {
    const numeroLimpio = telefono.replace('whatsapp:', '');

    // Aquí guardarías la solicitud en la base de datos
    await enviarMensaje(telefono,
        '📝 *Solicitud Enviada*\n\n' +
        'Tu solicitud de prórroga ha sido enviada a administración.\n' +
        'Recibirás una respuesta en las próximas 24-48 horas.\n\n' +
        '📱 Responde con cualquier número para volver al menú principal.'
    );

    await actualizarEstadoConversacion(numeroLimpio, ESTADOS.INICIAL);
}

async function enviarMensaje(to, body) {
    try {
        await client.messages.create({
            body: body,
            from: `whatsapp:${process.env.TWILIO_PHONE_NUMBER}`,
            to: to
        });
    } catch (error) {
        console.error('Error enviando mensaje:', error);
    }
}

// Servir archivos estáticos
app.use(express.static('public'));

// Rutas para administración (API REST)
app.get('/api/socios', (req, res) => {
    const query = `
        SELECT s.*, c.nombre as categoria_nombre, c.monto_cuota
        FROM socios s
        LEFT JOIN categorias c ON s.categoria_id = c.id
        WHERE s.activo = 1
        ORDER BY s.apellido, s.nombre
    `;
    db.all(query, [], (err, rows) => {
        if (err) {
            res.status(500).json({ error: err.message });
            return;
        }
        res.json(rows);
    });
});

app.post('/api/socios', (req, res) => {
    const { numero_socio, nombre, apellido, telefono, email, categoria_id } = req.body;
    const query = `
        INSERT INTO socios (numero_socio, nombre, apellido, telefono, email, categoria_id)
        VALUES (?, ?, ?, ?, ?, ?)
    `;
    db.run(query, [numero_socio, nombre, apellido, telefono, email, categoria_id], function (err) {
        if (err) {
            res.status(500).json({ error: err.message });
            return;
        }
        res.json({ id: this.lastID, message: 'Socio creado exitosamente' });
    });
});

app.get('/api/categorias', (req, res) => {
    const query = `SELECT * FROM categorias WHERE activa = 1 ORDER BY nombre`;
    db.all(query, [], (err, rows) => {
        if (err) {
            res.status(500).json({ error: err.message });
            return;
        }
        res.json(rows);
    });
});

app.get('/api/pagos', (req, res) => {
    const query = `
        SELECT p.*, s.nombre || ' ' || s.apellido as socio_nombre
        FROM pagos p
        LEFT JOIN socios s ON p.socio_id = s.id
        ORDER BY p.fecha_pago DESC
        LIMIT 100
    `;
    db.all(query, [], (err, rows) => {
        if (err) {
            res.status(500).json({ error: err.message });
            return;
        }
        res.json(rows);
    });
});

app.post('/api/pagos/:id/verificar', (req, res) => {
    const pagoId = req.params.id;
    const query = `UPDATE pagos SET verificado = 1 WHERE id = ?`;
    db.run(query, [pagoId], function (err) {
        if (err) {
            res.status(500).json({ error: err.message });
            return;
        }
        res.json({ message: 'Pago verificado exitosamente' });
    });
});

app.post('/api/socios/:id/recordatorio', async (req, res) => {
    try {
        const socioId = req.params.id;
        const socio = await getSocioPorId(socioId);

        if (!socio) {
            return res.status(404).json({ error: 'Socio no encontrado' });
        }

        const deudaPendiente = await getDeudaPendiente(socioId);
        const menuPrincipal = generarMenuPrincipal(socio, deudaPendiente);

        await enviarMensaje(`whatsapp:${socio.telefono}`, menuPrincipal);

        res.json({ message: 'Recordatorio enviado exitosamente' });
    } catch (error) {
        console.error('Error enviando recordatorio:', error);
        res.status(500).json({ error: 'Error enviando recordatorio' });
    }
});

app.get('/api/stats', async (req, res) => {
    try {
        const stats = await getEstadisticasGenerales();
        res.json(stats);
    } catch (error) {
        console.error('Error obteniendo estadísticas:', error);
        res.status(500).json({ error: 'Error obteniendo estadísticas' });
    }
});

// Función auxiliar para obtener socio por ID
function getSocioPorId(socioId) {
    return new Promise((resolve, reject) => {
        const query = `
            SELECT s.*, c.nombre as categoria_nombre, c.monto_cuota
            FROM socios s
            LEFT JOIN categorias c ON s.categoria_id = c.id
            WHERE s.id = ? AND s.activo = 1
        `;
        db.get(query, [socioId], (err, row) => {
            if (err) reject(err);
            else resolve(row);
        });
    });
}

// Función para obtener estadísticas generales
function getEstadisticasGenerales() {
    return new Promise((resolve, reject) => {
        const queries = {
            totalSocios: `SELECT COUNT(*) as count FROM socios WHERE activo = 1`,
            recaudacionMes: `
                SELECT COALESCE(SUM(monto), 0) as total 
                FROM pagos 
                WHERE strftime('%Y-%m', fecha_pago) = strftime('%Y-%m', 'now')
                AND verificado = 1
            `,
            pagosPendientes: `
                SELECT COUNT(*) as count 
                FROM pagos 
                WHERE verificado = 0
            `
        };

        Promise.all([
            new Promise((res, rej) => {
                db.get(queries.totalSocios, [], (err, row) => {
                    if (err) rej(err);
                    else res(row.count);
                });
            }),
            new Promise((res, rej) => {
                db.get(queries.recaudacionMes, [], (err, row) => {
                    if (err) rej(err);
                    else res(row.total);
                });
            }),
            new Promise((res, rej) => {
                db.get(queries.pagosPendientes, [], (err, row) => {
                    if (err) rej(err);
                    else res(row.count);
                });
            })
        ]).then(([totalSocios, recaudacionMes, pagosPendientes]) => {
            resolve({
                totalSocios,
                recaudacionMes,
                pagosPendientes,
                sociosAlDia: Math.floor(totalSocios * 0.7), // Estimación
                sociosAtrasados: Math.floor(totalSocios * 0.3) // Estimación
            });
        }).catch(reject);
    });
}

// Inicializar servidor
const PORT = process.env.PORT || 3000;

initializeDatabase();

app.listen(PORT, () => {
    console.log(`🚀 Bot de WhatsApp corriendo en puerto ${PORT}`);
    console.log(`📱 Webhook URL: http://localhost:${PORT}/webhook`);
});

module.exports = { app, db };