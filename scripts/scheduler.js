const cron = require('node-cron');
const sqlite3 = require('sqlite3').verbose();
const twilio = require('twilio');
require('dotenv').config();

// Configuración de Twilio
const client = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);

// Configuración de base de datos
const db = new sqlite3.Database('./asociacion.db');

// Configuración de recordatorios
const RECORDATORIO_CONFIG = {
    diasAntes: [7, 3, 1], // Días antes del vencimiento
    horaEnvio: { hora: 10, minuto: 0 }, // 10:00 AM
    diasVencimiento: 10 // Día del mes que vence la cuota
};

// Función para obtener socios con deuda
function getSociosConDeuda() {
    return new Promise((resolve, reject) => {
        const query = `
            WITH meses_requeridos AS (
                SELECT 
                    s.id as socio_id,
                    s.nombre,
                    s.apellido,
                    s.telefono,
                    s.numero_socio,
                    c.monto_cuota,
                    c.nombre as categoria_nombre,
                    strftime('%Y-%m', date('now')) as mes_actual
                FROM socios s
                LEFT JOIN categorias c ON s.categoria_id = c.id
                WHERE s.activo = 1 AND c.monto_cuota > 0
            ),
            pagos_actuales AS (
                SELECT DISTINCT 
                    socio_id,
                    mes_correspondiente
                FROM pagos 
                WHERE verificado = 1
                AND mes_correspondiente = strftime('%Y-%m', date('now'))
            )
            SELECT 
                mr.*
            FROM meses_requeridos mr
            LEFT JOIN pagos_actuales pa ON mr.socio_id = pa.socio_id
            WHERE pa.socio_id IS NULL
        `;
        
        db.all(query, [], (err, rows) => {
            if (err) reject(err);
            else resolve(rows);
        });
    });
}

// Función para obtener deuda detallada de un socio
function getDeudaDetallada(socioId) {
    return new Promise((resolve, reject) => {
        const query = `
            WITH RECURSIVE meses_desde_ingreso(mes, socio_id) AS (
                SELECT 
                    strftime('%Y-%m', fecha_ingreso) as mes,
                    id as socio_id
                FROM socios 
                WHERE id = ?
                
                UNION ALL
                
                SELECT 
                    strftime('%Y-%m', date(mes || '-01', '+1 month')) as mes,
                    socio_id
                FROM meses_desde_ingreso
                WHERE date(mes || '-01') <= date('now')
            )
            SELECT 
                mdi.mes,
                s.nombre,
                s.apellido,
                s.numero_socio,
                s.telefono,
                c.monto_cuota,
                CASE WHEN p.mes_correspondiente IS NULL THEN 'pendiente' ELSE 'pagado' END as estado
            FROM meses_desde_ingreso mdi
            JOIN socios s ON mdi.socio_id = s.id
            LEFT JOIN categorias c ON s.categoria_id = c.id
            LEFT JOIN pagos p ON p.socio_id = mdi.socio_id 
                AND p.mes_correspondiente = mdi.mes 
                AND p.verificado = 1
            WHERE c.monto_cuota > 0
            ORDER BY mdi.mes DESC
        `;
        
        db.all(query, [socioId], (err, rows) => {
            if (err) reject(err);
            else resolve(rows);
        });
    });
}

// Función para registrar recordatorio enviado
function registrarRecordatorioEnviado(socioId, tipo) {
    return new Promise((resolve, reject) => {
        const query = `
            INSERT INTO recordatorios_enviados (socio_id, tipo, fecha_envio)
            VALUES (?, ?, CURRENT_TIMESTAMP)
        `;
        
        // Crear tabla si no existe
        db.run(`
            CREATE TABLE IF NOT EXISTS recordatorios_enviados (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                socio_id INTEGER NOT NULL,
                tipo TEXT NOT NULL, -- 'previo_7', 'previo_3', 'previo_1', 'vencimiento', 'post_vencimiento'
                fecha_envio DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (socio_id) REFERENCES socios (id)
            )
        `, (err) => {
            if (err && !err.message.includes('already exists')) {
                reject(err);
                return;
            }
            
            db.run(query, [socioId, tipo], function(err) {
                if (err) reject(err);
                else resolve(this.lastID);
            });
        });
    });
}

// Función para verificar si ya se envió recordatorio
function yaSeEnvioRecordatorio(socioId, tipo, diasAtras = 1) {
    return new Promise((resolve, reject) => {
        const query = `
            SELECT COUNT(*) as count 
            FROM recordatorios_enviados 
            WHERE socio_id = ? 
            AND tipo = ? 
            AND fecha_envio >= datetime('now', '-${diasAtras} days')
        `;
        
        db.get(query, [socioId, tipo], (err, row) => {
            if (err) reject(err);
            else resolve(row.count > 0);
        });
    });
}

// Función para enviar mensaje de WhatsApp
async function enviarMensaje(telefono, mensaje) {
    try {
        await client.messages.create({
            body: mensaje,
            from: `whatsapp:${process.env.TWILIO_PHONE_NUMBER}`,
            to: `whatsapp:${telefono}`
        });
        console.log(`✅ Mensaje enviado a ${telefono}`);
        return true;
    } catch (error) {
        console.error(`❌ Error enviando mensaje a ${telefono}:`, error.message);
        return false;
    }
}

// Función para generar mensaje de recordatorio previo
function generarMensajeRecordatorio(socio, diasRestantes, deudaDetallada) {
    const mesesPendientes = deudaDetallada.filter(d => d.estado === 'pendiente');
    const totalDeuda = mesesPendientes.length * socio.monto_cuota;
    
    let mensaje = `🏛️ *Recordatorio de Cuota*\n\n`;
    mensaje += `Hola *${socio.nombre} ${socio.apellido}*\n`;
    mensaje += `Socio N° ${socio.numero_socio}\n\n`;
    
    if (diasRestantes > 0) {
        mensaje += `⏰ Tu cuota vence en *${diasRestantes} día(s)*\n`;
        mensaje += `📅 Fecha de vencimiento: ${RECORDATORIO_CONFIG.diasVencimiento} del mes actual\n\n`;
    } else if (diasRestantes === 0) {
        mensaje += `🚨 *Tu cuota vence HOY*\n\n`;
    } else {
        mensaje += `⚠️ Tu cuota está *vencida* desde hace ${Math.abs(diasRestantes)} día(s)\n\n`;
    }
    
    if (mesesPendientes.length > 1) {
        mensaje += `📋 Tienes *${mesesPendientes.length} cuotas pendientes*:\n`;
        mesesPendientes.slice(-3).forEach(mes => {
            const [year, month] = mes.mes.split('-');
            const fecha = new Date(year, month - 1);
            const mesNombre = fecha.toLocaleDateString('es-AR', { month: 'long', year: 'numeric' });
            mensaje += `• ${mesNombre}\n`;
        });
        mensaje += `\n💰 Total adeudado: *$${totalDeuda.toLocaleString()}*\n\n`;
    } else {
        mensaje += `💰 Monto: *$${socio.monto_cuota.toLocaleString()}*\n\n`;
    }
    
    mensaje += `💳 *Métodos de pago:*\n`;
    mensaje += `🏦 Transferencia: CBU 0000003100010203050709\n`;
    mensaje += `💚 Mercado Pago: CVU 0000003100010203050710\n`;
    mensaje += `🏢 Efectivo en sede (Lun-Vie 9-17hs)\n\n`;
    
    mensaje += `📱 Responde a este mensaje para:\n`;
    mensaje += `• Confirmar tu pago\n`;
    mensaje += `• Solicitar prórroga\n`;
    mensaje += `• Consultar tu estado de cuenta\n\n`;
    
    mensaje += `Gracias por ser parte de nuestra asociación 🙏`;
    
    return mensaje;
}

// Función para enviar recordatorios previos
async function enviarRecordatoriosPrevios() {
    try {
        console.log('🔍 Verificando recordatorios previos...');
        
        const hoy = new Date();
        const diaActual = hoy.getDate();
        const diasAlVencimiento = RECORDATORIO_CONFIG.diasVencimiento - diaActual;
        
        // Verificar si corresponde enviar recordatorio
        const debeEnviar = RECORDATORIO_CONFIG.diasAntes.includes(diasAlVencimiento);
        
        if (!debeEnviar) {
            console.log(`ℹ️  No corresponde enviar recordatorios hoy (faltan ${diasAlVencimiento} días)`);
            return;
        }
        
        const tipoRecordatorio = `previo_${diasAlVencimiento}`;
        const sociosConDeuda = await getSociosConDeuda();
        
        console.log(`📨 Enviando recordatorios a ${sociosConDeuda.length} socios (${tipoRecordatorio})`);
        
        for (const socio of sociosConDeuda) {
            try {
                // Verificar si ya se envió recordatorio
                const yaEnviado = await yaSeEnvioRecordatorio(socio.socio_id, tipoRecordatorio);
                if (yaEnviado) {
                    console.log(`⏭️  Recordatorio ya enviado a ${socio.nombre} ${socio.apellido}`);
                    continue;
                }
                
                // Obtener deuda detallada
                const deudaDetallada = await getDeudaDetallada(socio.socio_id);
                
                // Generar y enviar mensaje
                const mensaje = generarMensajeRecordatorio(socio, diasAlVencimiento, deudaDetallada);
                const enviado = await enviarMensaje(socio.telefono, mensaje);
                
                if (enviado) {
                    await registrarRecordatorioEnviado(socio.socio_id, tipoRecordatorio);
                    console.log(`✅ Recordatorio enviado a ${socio.nombre} ${socio.apellido}`);
                }
                
                // Pausa entre mensajes para evitar límites de rate
                await new Promise(resolve => setTimeout(resolve, 2000));
                
            } catch (error) {
                console.error(`❌ Error procesando socio ${socio.nombre}:`, error.message);
            }
        }
        
        console.log('✅ Proceso de recordatorios completado');
        
    } catch (error) {
        console.error('❌ Error en enviarRecordatoriosPrevios:', error);
    }
}

// Función para enviar recordatorios de vencimiento
async function enviarRecordatoriosVencimiento() {
    try {
        console.log('🚨 Verificando recordatorios de vencimiento...');
        
        const hoy = new Date();
        const diaActual = hoy.getDate();
        
        // Solo enviar el día de vencimiento
        if (diaActual !== RECORDATORIO_CONFIG.diasVencimiento) {
            return;
        }
        
        const tipoRecordatorio = 'vencimiento';
        const sociosConDeuda = await getSociosConDeuda();
        
        console.log(`🚨 Enviando recordatorios de vencimiento a ${sociosConDeuda.length} socios`);
        
        for (const socio of sociosConDeuda) {
            try {
                const yaEnviado = await yaSeEnvioRecordatorio(socio.socio_id, tipoRecordatorio);
                if (yaEnviado) continue;
                
                const deudaDetallada = await getDeudaDetallada(socio.socio_id);
                const mensaje = generarMensajeRecordatorio(socio, 0, deudaDetallada);
                const enviado = await enviarMensaje(socio.telefono, mensaje);
                
                if (enviado) {
                    await registrarRecordatorioEnviado(socio.socio_id, tipoRecordatorio);
                }
                
                await new Promise(resolve => setTimeout(resolve, 2000));
                
            } catch (error) {
                console.error(`❌ Error procesando socio ${socio.nombre}:`, error.message);
            }
        }
        
    } catch (error) {
        console.error('❌ Error en enviarRecordatoriosVencimiento:', error);
    }
}

// Función para enviar recordatorios post-vencimiento
async function enviarRecordatoriosPostVencimiento() {
    try {
        console.log('⚠️  Verificando recordatorios post-vencimiento...');
        
        const hoy = new Date();
        const diaActual = hoy.getDate();
        
        // Enviar cada 7 días después del vencimiento
        const diasDespuesVencimiento = diaActual - RECORDATORIO_CONFIG.diasVencimiento;
        if (diasDespuesVencimiento <= 0 || diasDespuesVencimiento % 7 !== 0) {
            return;
        }
        
        const tipoRecordatorio = 'post_vencimiento';
        const sociosConDeuda = await getSociosConDeuda();
        
        console.log(`⚠️  Enviando recordatorios post-vencimiento a ${sociosConDeuda.length} socios`);
        
        for (const socio of sociosConDeuda) {
            try {
                const yaEnviado = await yaSeEnvioRecordatorio(socio.socio_id, tipoRecordatorio, 6);
                if (yaEnviado) continue;
                
                const deudaDetallada = await getDeudaDetallada(socio.socio_id);
                const mensaje = generarMensajeRecordatorio(socio, -diasDespuesVencimiento, deudaDetallada);
                const enviado = await enviarMensaje(socio.telefono, mensaje);
                
                if (enviado) {
                    await registrarRecordatorioEnviado(socio.socio_id, tipoRecordatorio);
                }
                
                await new Promise(resolve => setTimeout(resolve, 2000));
                
            } catch (error) {
                console.error(`❌ Error procesando socio ${socio.nombre}:`, error.message);
            }
        }
        
    } catch (error) {
        console.error('❌ Error en enviarRecordatoriosPostVencimiento:', error);
    }
}

// Configurar tareas programadas
function iniciarScheduler() {
    console.log('🚀 Iniciando sistema de recordatorios automáticos...');
    
    // Recordatorios diarios a las 10:00 AM
    cron.schedule('0 10 * * *', async () => {
        console.log('\n📅 Ejecutando verificación diaria de recordatorios...');
        await enviarRecordatoriosPrevios();
        await enviarRecordatoriosVencimiento();
        await enviarRecordatoriosPostVencimiento();
    });
    
    // Reporte semanal los lunes a las 9:00 AM
    cron.schedule('0 9 * * 1', async () => {
        console.log('\n📊 Generando reporte semanal...');
        await generarReporteSemanal();
    });
    
    console.log('⏰ Scheduler configurado:');
    console.log('   - Recordatorios diarios: 10:00 AM');
    console.log('   - Reporte semanal: Lunes 9:00 AM');
}

// Función para generar reporte semanal
async function generarReporteSemanal() {
    try {
        const sociosConDeuda = await getSociosConDeuda();
        const estadisticas = await obtenerEstadisticasSemana();
        
        let reporte = `📊 *Reporte Semanal - Asociación Civil*\n\n`;
        reporte += `📅 Semana del ${new Date().toLocaleDateString()}\n\n`;
        reporte += `👥 Total socios con deuda: ${sociosConDeuda.length}\n`;
        reporte += `💰 Recaudación esta semana: $${estadisticas.recaudacionSemana.toLocaleString()}\n`;
        reporte += `📨 Recordatorios enviados: ${estadisticas.recordatoriosEnviados}\n\n`;
        
        if (sociosConDeuda.length > 0) {
            reporte += `⚠️ *Socios con mayor deuda:*\n`;
            // Mostrar top 5 deudores
            const topDeudores = sociosConDeuda.slice(0, 5);
            topDeudores.forEach(socio => {
                reporte += `• ${socio.nombre} ${socio.apellido} - $${socio.monto_cuota.toLocaleString()}\n`;
            });
        }
        
        // Enviar reporte a administración
        if (process.env.ADMIN_PHONE) {
            await enviarMensaje(process.env.ADMIN_PHONE, reporte);
        }
        
        console.log('📊 Reporte semanal generado y enviado');
        
    } catch (error) {
        console.error('❌ Error generando reporte semanal:', error);
    }
}

function obtenerEstadisticasSemana() {
    return new Promise((resolve, reject) => {
        const queries = {
            recaudacion: `
                SELECT COALESCE(SUM(monto), 0) as total
                FROM pagos 
                WHERE fecha_pago >= date('now', '-7 days')
                AND verificado = 1
            `,
            recordatorios: `
                SELECT COUNT(*) as count
                FROM recordatorios_enviados 
                WHERE fecha_envio >= date('now', '-7 days')
            `
        };
        
        Promise.all([
            new Promise((res, rej) => {
                db.get(queries.recaudacion, [], (err, row) => {
                    if (err) rej(err);
                    else res(row.total || 0);
                });
            }),
            new Promise((res, rej) => {
                db.get(queries.recordatorios, [], (err, row) => {
                    if (err) rej(err);
                    else res(row.count || 0);
                });
            })
        ]).then(([recaudacionSemana, recordatoriosEnviados]) => {
            resolve({ recaudacionSemana, recordatoriosEnviados });
        }).catch(reject);
    });
}

// Función para ejecutar manualmente (testing)
async function ejecutarManual() {
    console.log('🧪 Ejecutando recordatorios manualmente para testing...');
    await enviarRecordatoriosPrevios();
    await enviarRecordatoriosVencimiento();
    await enviarRecordatoriosPostVencimiento();
    process.exit(0);
}

// Ejecutar según argumentos de línea de comandos
if (require.main === module) {
    if (process.argv.includes('--manual')) {
        ejecutarManual();
    } else {
        iniciarScheduler();
    }
}

module.exports = {
    iniciarScheduler,
    enviarRecordatoriosPrevios,
    enviarRecordatoriosVencimiento,
    enviarRecordatoriosPostVencimiento
};