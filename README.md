# 🏛️ Bot de WhatsApp para Asociación Civil

Sistema completo de recordatorios de cuotas para asociaciones civiles con bot de WhatsApp, panel de administración y base de datos.

## 🚀 Características

- **Bot de WhatsApp** con menú interactivo
- **Panel de administración** web completo
- **Recordatorios automáticos** programados
- **Base de datos** SQLite (fácil migración a PostgreSQL/MySQL)
- **Gestión de socios** y categorías
- **Control de pagos** y verificación
- **Estadísticas** y reportes
- **Sistema de prórroga** de pagos

## 📋 Requisitos previos

- Node.js 16+ 
- Cuenta de Twilio con WhatsApp Business API
- Número de WhatsApp verificado en Twilio

## 🛠️ Instalación

### 1. Clonar e instalar dependencias

```bash
# Crear directorio del proyecto
mkdir bot-whatsapp-asociacion
cd bot-whatsapp-asociacion

# Instalar dependencias
npm install
```

### 2. Configurar variables de entorno

Copia el archivo `.env.example` a `.env` y configura tus credenciales:

```bash
cp .env.example .env
```

Edita el archivo `.env` con tus datos reales:

```env
# Configuración de Twilio (OBLIGATORIO)
TWILIO_ACCOUNT_SID=tu_account_sid_de_twilio
TWILIO_AUTH_TOKEN=tu_auth_token_de_twilio
TWILIO_PHONE_NUMBER=+14155238886

# Configuración del servidor
PORT=3000
NODE_ENV=development

# Configuración de la aplicación
APP_NAME=Bot Asociación Civil
ADMIN_EMAIL=admin@asociacion.org
ADMIN_PHONE=+5411123456789
```

### 3. Configurar Twilio WhatsApp

1. Ve a [Twilio Console](https://console.twilio.com/)
2. Navega a **Messaging > Try it out > Send a WhatsApp message**
3. Sigue las instrucciones para activar tu WhatsApp Sandbox
4. Configura el webhook URL: `https://tu-dominio.com/webhook`

### 4. Inicializar base de datos

```bash
# Crear base de datos y tablas
npm run init-db

# Poblar con datos de ejemplo
npm run seed-db
```

### 5. Iniciar el servidor

```bash
# Modo desarrollo
npm run dev

# Modo producción
npm start
```

## 🌐 Configuración del Webhook

### Desarrollo local (con ngrok)

```bash
# Instalar ngrok
npm install -g ngrok

# Exponer puerto local
ngrok http 3000

# Usar la URL HTTPS que ngrok proporciona
# Ejemplo: https://abc123.ngrok.io/webhook
```

### Producción

Configura el webhook en Twilio Console:
- URL: `https://tu-dominio.com/webhook`
- Método: POST

## 📱 Uso del Bot

### Menú principal del bot:

1. **Ya pagué** - Enviar comprobante de pago
2. **Ver detalle de cuenta** - Estado actual y deuda
3. **Solicitar prórroga** - Pedir extensión de pago
4. **Métodos de pago** - Ver opciones disponibles
5. **Hablar con administración** - Contacto directo

### Comandos para socios:

- Envía cualquier mensaje para activar el menú
- Responde con números (1-5) para navegar
- Envía fotos de comprobantes cuando se solicite
- Escribe texto libre para solicitudes de prórroga

## 🔧 Panel de Administración

Accede al panel en: `http://localhost:3000/admin.html`

### Funcionalidades:

- **Dashboard**: Estadísticas generales y gráficos
- **Gestión de socios**: Ver, crear y editar socios
- **Control de pagos**: Verificar y gestionar pagos
- **Recordatorios**: Enviar recordatorios manuales

## ⏰ Sistema de Recordatorios Automáticos

### Configuración automática:

```bash
# Iniciar sistema de recordatorios
node scripts/scheduler.js

# Ejecutar una vez para testing
node scripts/scheduler.js --manual
```

### Tipos de recordatorios:

- **7 días antes** del vencimiento
- **3 días antes** del vencimiento  
- **1 día antes** del vencimiento
- **Día de vencimiento**
- **Post-vencimiento** (cada 7 días)

## 📊 API REST

### Endpoints principales:

```bash
# Socios
GET    /api/socios          # Listar socios
POST   /api/socios          # Crear socio
POST   /api/socios/:id/recordatorio  # Enviar recordatorio