const sqlite3 = require('sqlite3').verbose();
const path = require('path');

const db = new sqlite3.Database('./asociacion.db');

// Datos de ejemplo para categorías
const categorias = [
    {
        nombre: 'Socio Activo',
        monto_cuota: 5000.00,
        descripcion: 'Socio con todos los beneficios y derechos'
    },
    {
        nombre: 'Socio Adherente',
        monto_cuota: 3000.00,
        descripcion: 'Socio con beneficios limitados'
    },
    {
        nombre: 'Socio Juvenil',
        monto_cuota: 2000.00,
        descripcion: 'Socio menor de 25 años'
    },
    {
        nombre: 'Socio Honorario',
        monto_cuota: 0.00,
        descripcion: 'Socio exento de cuota mensual'
    }
];

// Datos de ejemplo para socios
const socios = [
    {
        numero_socio: '001',
        nombre: 'Juan Carlos',
        apellido: 'Pérez',
        telefono: '+5491123456789',
        email: 'juan.perez@email.com',
        categoria_id: 1
    },
    {
        numero_socio: '002',
        nombre: 'María Elena',
        apellido: 'González',
        telefono: '+5491123456790',
        email: 'maria.gonzalez@email.com',
        categoria_id: 1
    },
    {
        numero_socio: '003',
        nombre: 'Roberto',
        apellido: 'Martínez',
        telefono: '+5491123456791',
        email: 'roberto.martinez@email.com',
        categoria_id: 2
    },
    {
        numero_socio: '004',
        nombre: 'Ana Sofía',
        apellido: 'López',
        telefono: '+5491123456792',
        email: 'ana.lopez@email.com',
        categoria_id: 3
    },
    {
        numero_socio: '005',
        nombre: 'Carlos Alberto',
        apellido: 'Rodríguez',
        telefono: '+5491123456793',
        email: 'carlos.rodriguez@email.com',
        categoria_id: 4
    }
];

// Función para insertar categorías
function insertarCategorias() {
    return new Promise((resolve, reject) => {
        const stmt = db.prepare(`
            INSERT OR REPLACE INTO categorias (nombre, monto_cuota, descripcion) 
            VALUES (?, ?, ?)
        `);
        
        let completed = 0;
        categorias.forEach(categoria => {
            stmt.run([categoria.nombre, categoria.monto_cuota, categoria.descripcion], (err) => {
                if (err) {
                    console.error('Error insertando categoría:', err);
                } else {
                    console.log(`✅ Categoría insertada: ${categoria.nombre}`);
                }
                completed++;
                if (completed === categorias.length) {
                    stmt.finalize();
                    resolve();
                }
            });
        });
    });
}

// Función para insertar socios
function insertarSocios() {
    return new Promise((resolve, reject) => {
        const stmt = db.prepare(`
            INSERT OR REPLACE INTO socios (numero_socio, nombre, apellido, telefono, email, categoria_id) 
            VALUES (?, ?, ?, ?, ?, ?)
        `);
        
        let completed = 0;
        socios.forEach(socio => {
            stmt.run([
                socio.numero_socio, 
                socio.nombre, 
                socio.apellido, 
                socio.telefono, 
                socio.email, 
                socio.categoria_id
            ], (err) => {
                if (err) {
                    console.error('Error insertando socio:', err);
                } else {
                    console.log(`✅ Socio insertado: ${socio.nombre} ${socio.apellido}`);
                }
                completed++;
                if (completed === socios.length) {
                    stmt.finalize();
                    resolve();
                }
            });
        });
    });
}

// Función para insertar algunos pagos de ejemplo
function insertarPagosEjemplo() {
    return new Promise((resolve, reject) => {
        const pagosEjemplo = [
            // Juan Carlos - Socio al día
            { socio_id: 1, monto: 5000, mes_correspondiente: '2024-01', metodo_pago: 'transferencia', verificado: 1 },
            { socio_id: 1, monto: 5000, mes_correspondiente: '2024-02', metodo_pago: 'transferencia', verificado: 1 },
            { socio_id: 1, monto: 5000, mes_correspondiente: '2024-03', metodo_pago: 'efectivo', verificado: 1 },
            
            // María Elena - debe 1 mes
            { socio_id: 2, monto: 5000, mes_correspondiente: '2024-01', metodo_pago: 'transferencia', verificado: 1 },
            { socio_id: 2, monto: 5000, mes_correspondiente: '2024-02', metodo_pago: 'transferencia', verificado: 1 },
            
            // Roberto - debe 2 meses (solo pagó enero)
            { socio_id: 3, monto: 3000, mes_correspondiente: '2024-01', metodo_pago: 'mercadopago', verificado: 1 },
            
            // Ana Sofía - al día (cuota juvenil)
            { socio_id: 4, monto: 2000, mes_correspondiente: '2024-01', metodo_pago: 'transferencia', verificado: 1 },
            { socio_id: 4, monto: 2000, mes_correspondiente: '2024-02', metodo_pago: 'transferencia', verificado: 1 },
            { socio_id: 4, monto: 2000, mes_correspondiente: '2024-03', metodo_pago: 'efectivo', verificado: 1 }
            
            // Carlos Alberto es socio honorario, no paga cuotas
        ];

        const stmt = db.prepare(`
            INSERT OR REPLACE INTO pagos (socio_id, monto, mes_correspondiente, metodo_pago, verificado) 
            VALUES (?, ?, ?, ?, ?)
        `);
        
        let completed = 0;
        pagosEjemplo.forEach(pago => {
            stmt.run([
                pago.socio_id,
                pago.monto,
                pago.mes_correspondiente,
                pago.metodo_pago,
                pago.verificado
            ], (err) => {
                if (err) {
                    console.error('Error insertando pago:', err);
                } else {
                    console.log(`✅ Pago insertado: Socio ${pago.socio_id} - ${pago.mes_correspondiente}`);
                }
                completed++;
                if (completed === pagosEjemplo.length) {
                    stmt.finalize();
                    resolve();
                }
            });
        });
    });
}

// Función principal
async function seedDatabase() {
    try {
        console.log('🌱 Iniciando population de la base de datos...\n');
        
        console.log('📝 Insertando categorías...');
        await insertarCategorias();
        
        console.log('\n👥 Insertando socios...');
        await insertarSocios();
        
        console.log('\n💰 Insertando pagos de ejemplo...');
        await insertarPagosEjemplo();
        
        console.log('\n✅ Base de datos poblada exitosamente!');
        console.log('\n📊 Resumen:');
        console.log(`- ${categorias.length} categorías insertadas`);
        console.log(`- ${socios.length} socios insertados`);
        console.log('- Pagos de ejemplo para testing');
        
        console.log('\n🔍 Para verificar los datos, puedes usar:');
        console.log('SELECT * FROM socios;');
        console.log('SELECT * FROM categorias;');
        console.log('SELECT * FROM pagos;');
        
    } catch (error) {
        console.error('❌ Error poblando la base de datos:', error);
    } finally {
        db.close((err) => {
            if (err) {
                console.error('Error cerrando la base de datos:', err);
            } else {
                console.log('\n📦 Conexión a la base de datos cerrada.');
            }
        });
    }
}

// Ejecutar si se llama directamente
if (require.main === module) {
    seedDatabase();
}

module.exports = { seedDatabase };