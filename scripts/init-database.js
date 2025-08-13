const sqlite3 = require('sqlite3').verbose();
const path = require('path');

console.log('🗄️  Inicializando base de datos...\n');

const db = new sqlite3.Database('./asociacion.db', (err) => {
    if (err) {
        console.error('❌ Error conectando a la base de datos:', err.message);
        process.exit(1);
    }
    console.log('✅ Conectado a la base de datos SQLite.');
});

// Función para crear todas las tablas
function crearTablas() {
    return new Promise((resolve, reject) => {
        const tablas = [
            {
                nombre: 'categorias',
                sql: `
                    CREATE TABLE IF NOT EXISTS categorias (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        nombre TEXT NOT NULL UNIQUE,
                        monto_cuota DECIMAL(10,2) NOT NULL,
                        descripcion TEXT,
                        activa BOOLEAN DEFAULT 1,
                        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
                    )
                `
            },
            {
                nombre: 'socios',
                sql: `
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
                `
            },
            {
                nombre: 'pagos',
                sql: `
                    CREATE TABLE IF NOT EXISTS pagos (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        socio_id INTEGER NOT NULL,
                        monto DECIMAL(10,2) NOT NULL,
                        fecha_pago DATETIME DEFAULT CURRENT_TIMESTAMP,
                        mes_correspondiente TEXT NOT NULL,
                        metodo_pago TEXT,
                        numero_comprobante TEXT,
                        observaciones TEXT,
                        verificado BOOLEAN DEFAULT 0,
                        FOREIGN KEY (socio_id) REFERENCES socios (id)
                    )
                `
            },
            {
                nombre: 'conversaciones',
                sql: `
                    CREATE TABLE IF NOT EXISTS conversaciones (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        telefono TEXT NOT NULL,
                        estado TEXT DEFAULT 'inicial',
                        data TEXT,
                        ultimo_mensaje DATETIME DEFAULT CURRENT_TIMESTAMP
                    )
                `
            },
            {
                nombre: 'recordatorios_enviados',
                sql: `
                    CREATE TABLE IF NOT EXISTS recordatorios_enviados (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        socio_id INTEGER NOT NULL,
                        tipo TEXT NOT NULL,
                        fecha_envio DATETIME DEFAULT CURRENT_TIMESTAMP,
                        FOREIGN KEY (socio_id) REFERENCES socios (id)
                    )
                `
            }
        ];

        let completadas = 0;
        
        tablas.forEach(tabla => {
            db.run(tabla.sql, (err) => {
                if (err) {
                    console.error(`❌ Error creando tabla ${tabla.nombre}:`, err.message);
                    reject(err);
                    return;
                }
                
                console.log(`✅ Tabla '${tabla.nombre}' creada/verificada`);
                completadas++;
                
                if (completadas === tablas.length) {
                    resolve();
                }
            });
        });
    });
}

// Función para insertar datos iniciales
function insertarDatosIniciales() {
    return new Promise((resolve, reject) => {
        console.log('\n📝 Insertando datos iniciales...');
        
        // Insertar categorías por defecto
        const categorias = [
            ['Socio Activo', 5000.00, 'Socio con todos los beneficios'],
            ['Socio Adherente', 3000.00, 'Socio con beneficios limitados'],
            ['Socio Juvenil', 2000.00, 'Socio menor de 25 años'],
            ['Socio Honorario', 0.00, 'Socio exento de cuota']
        ];

        const stmt = db.prepare(`
            INSERT OR IGNORE INTO categorias (nombre, monto_cuota, descripcion) 
            VALUES (?, ?, ?)
        `);
        
        let completadas = 0;
        
        categorias.forEach(categoria => {
            stmt.run(categoria, (err) => {
                if (err) {
                    console.error('❌ Error insertando categoría:', err.message);
                } else {
                    console.log(`✅ Categoría insertada: ${categoria[0]}`);
                }
                
                completadas++;
                if (completadas === categorias.length) {
                    stmt.finalize();
                    resolve();
                }
            });
        });
    });
}

// Función para insertar socios de ejemplo
function insertarSociosEjemplo() {
    return new Promise((resolve, reject) => {
        console.log('\n👥 Insertando socios de ejemplo...');
        
        const socios = [
            ['001', 'Juan Carlos', 'Pérez', '+5491123456789', 'juan.perez@email.com', 1],
            ['002', 'María Elena', 'González', '+5491123456790', 'maria.gonzalez@email.com', 1],
            ['003', 'Roberto', 'Martínez', '+5491123456791', 'roberto.martinez@email.com', 2],
            ['004', 'Ana Sofía', 'López', '+5491123456792', 'ana.lopez@email.com', 3],
            ['005', 'Carlos Alberto', 'Rodríguez', '+5491123456793', 'carlos.rodriguez@email.com', 4]
        ];

        const stmt = db.prepare(`
            INSERT OR IGNORE INTO socios (numero_socio, nombre, apellido, telefono, email, categoria_id) 
            VALUES (?, ?, ?, ?, ?, ?)
        `);
        
        let completados = 0;
        
        socios.forEach(socio => {
            stmt.run(socio, (err) => {
                if (err) {
                    console.error('❌ Error insertando socio:', err.message);
                } else {
                    console.log(`✅ Socio insertado: ${socio[1]} ${socio[2]}`);
                }
                
                completados++;
                if (completados === socios.length) {
                    stmt.finalize();
                    resolve();
                }
            });
        });
    });
}

// Función para insertar pagos de ejemplo
function insertarPagosEjemplo() {
    return new Promise((resolve, reject) => {
        console.log('\n💰 Insertando pagos de ejemplo...');
        
        const pagos = [
            // Juan Carlos - al día
            [1, 5000, '2024-01', 'transferencia', 1],
            [1, 5000, '2024-02', 'transferencia', 1],
            [1, 5000, '2024-03', 'efectivo', 1],
            
            // María Elena - debe 1 mes
            [2, 5000, '2024-01', 'transferencia', 1],
            [2, 5000, '2024-02', 'transferencia', 1],
            
            // Roberto - debe 2 meses
            [3, 3000, '2024-01', 'mercadopago', 1],
            
            // Ana Sofía - al día
            [4, 2000, '2024-01', 'transferencia', 1],
            [4, 2000, '2024-02', 'transferencia', 1],
            [4, 2000, '2024-03', 'efectivo', 1]
        ];

        const stmt = db.prepare(`
            INSERT OR IGNORE INTO pagos (socio_id, monto, mes_correspondiente, metodo_pago, verificado) 
            VALUES (?, ?, ?, ?, ?)
        `);
        
        let completados = 0;
        
        pagos.forEach(pago => {
            stmt.run(pago, (err) => {
                if (err) {
                    console.error('❌ Error insertando pago:', err.message);
                } else {
                    console.log(`✅ Pago insertado: Socio ${pago[0]} - ${pago[2]}`);
                }
                
                completados++;
                if (completados === pagos.length) {
                    stmt.finalize();
                    resolve();
                }
            });
        });
    });
}

// Función para verificar la integridad
function verificarIntegridad() {
    return new Promise((resolve, reject) => {
        console.log('\n🔍 Verificando integridad de la base de datos...');
        
        const consultas = [
            { nombre: 'Categorías', sql: 'SELECT COUNT(*) as count FROM categorias' },
            { nombre: 'Socios', sql: 'SELECT COUNT(*) as count FROM socios' },
            { nombre: 'Pagos', sql: 'SELECT COUNT(*) as count FROM pagos' }
        ];
        
        let completadas = 0;
        
        consultas.forEach(consulta => {
            db.get(consulta.sql, [], (err, row) => {
                if (err) {
                    console.error(`❌ Error en consulta ${consulta.nombre}:`, err.message);
                    reject(err);
                    return;
                }
                
                console.log(`✅ ${consulta.nombre}: ${row.count} registros`);
                completadas++;
                
                if (completadas === consultas.length) {
                    resolve();
                }
            });
        });
    });
}

// Función principal
async function inicializarBaseDatos() {
    try {
        console.log('🚀 Iniciando proceso de inicialización...\n');
        
        await crearTablas();
        console.log('\n✅ Todas las tablas creadas correctamente');
        
        await insertarDatosIniciales();
        console.log('\n✅ Datos iniciales insertados');
        
        await insertarSociosEjemplo();
        console.log('\n✅ Socios de ejemplo insertados');
        
        await insertarPagosEjemplo();
        console.log('\n✅ Pagos de ejemplo insertados');
        
        await verificarIntegridad();
        console.log('\n🎉 ¡Base de datos inicializada correctamente!');
        
        console.log('\n📋 Resumen:');
        console.log('- Base de datos: asociacion.db');
        console.log('- Tablas creadas: 5');
        console.log('- Categorías: 4');
        console.log('- Socios de ejemplo: 5'); 
        console.log('- Pagos de ejemplo: 9');
        
        console.log('\n🚀 Ahora puedes ejecutar: npm start');
        
    } catch (error) {
        console.error('\n❌ Error durante la inicialización:', error.message);
        process.exit(1);
    } finally {
        db.close((err) => {
            if (err) {
                console.error('❌ Error cerrando la base de datos:', err.message);
            } else {
                console.log('\n📦 Conexión a la base de datos cerrada.');
            }
            process.exit(0);
        });
    }
}

// Ejecutar si se llama directamente
if (require.main === module) {
    inicializarBaseDatos();
}

module.exports = { inicializarBaseDatos };