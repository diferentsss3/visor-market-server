const express = require('express');
const crypto = require('crypto');
const cors = require('cors');
const admin = require('firebase-admin');
const path = require('path');
require('dotenv').config();

const app = express();

// Разрешаем CORS для всех запросов
app.use(cors());

// Отключаем body-parser для raw body (нужно для проверки подписи ЮMoney)
app.use(express.urlencoded({ 
  extended: true, 
  verify: (req, res, buf) => {
    req.rawBody = buf.toString();
  }
}));

// Для JSON запросов
app.use(express.json());

// Инициализация Firebase Admin SDK
// Скачай serviceAccountKey.json из Firebase Console:
// Настройки проекта → Сервисные аккаунты → Сгенерировать новый приватный ключ
let serviceAccount;
try {
  serviceAccount = require('./serviceAccountKey.json');
} catch (error) {
  console.error('❌ Не найден serviceAccountKey.json');
  console.log('Скачай его из Firebase Console и положи рядом с server.js');
  process.exit(1);
}

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
  databaseURL: 'https://vison-market-default-rtdb.firebaseio.com'
});

const db = admin.database();

// Секретное слово из настроек ЮMoney (добавь в .env)
const YOOMONEY_SECRET = process.env.YOOMONEY_SECRET_KEY || 'your_secret_key_here';

// ===== ЭНДПОИНТ ДЛЯ УВЕДОМЛЕНИЙ ОТ ЮMONEY =====
app.post('/api/yoomoney-notification', async (req, res) => {
  try {
    const {
      operation_id,
      amount,
      label,
      sha1_hash,
      datetime,
      sender,
      notification_type
    } = req.body;

    console.log('📩 Получено уведомление от ЮMoney:', { 
      operation_id, 
      amount, 
      label,
      datetime 
    });

    // Проверка подписи (защита от подделок)
    const checkString = `${operation_id}&${amount}&${label}&${YOOMONEY_SECRET}`;
    const hash = crypto.createHash('sha1').update(checkString).digest('hex');

    if (hash !== sha1_hash) {
      console.error('❌ Неверная подпись уведомления');
      console.log('Ожидаемый hash:', hash);
      console.log('Полученный hash:', sha1_hash);
      return res.status(400).send('Invalid signature');
    }

    console.log('✅ Подпись верна');

    // Извлекаем userId из label (формат: visor_123456_1234567890)
    const match = label.match(/visor_(\d+)_\d+/);
    if (!match) {
      console.error('❌ Неверный формат label:', label);
      return res.status(400).send('Invalid label');
    }

    const userId = match[1];
    const amountNum = parseFloat(amount);

    console.log(`💰 Пополнение для пользователя ID: ${userId} на сумму ${amountNum} ₽`);

    // Получаем данные пользователя
    const userRef = db.ref(`users/${userId}`);
    const userSnapshot = await userRef.once('value');
    const user = userSnapshot.val();

    if (!user) {
      console.error('❌ Пользователь не найден:', userId);
      return res.status(404).send('User not found');
    }

    // Получаем текущий баланс пользователя
    const balanceRef = db.ref(`balances/${userId}`);
    const balanceSnapshot = await balanceRef.once('value');
    const currentBalance = balanceSnapshot.val() || 0;
    const newBalance = currentBalance + amountNum;

    // Обновляем баланс в Firebase
    await balanceRef.set(newBalance);
    console.log(`✅ Баланс обновлен: ${currentBalance} → ${newBalance}`);

    // Сохраняем транзакцию
    const transactionRef = db.ref('transactions').push();
    await transactionRef.set({
      userId: userId,
      username: user.username,
      type: 'deposit',
      amount: amountNum,
      method: 'yoomoney',
      date: new Date().toISOString(),
      status: 'completed',
      operationId: operation_id,
      notificationType: notification_type,
      sender: sender || null
    });

    console.log(`✅ Транзакция сохранена`);

    // Отправляем успешный ответ ЮMoney
    res.status(200).send('OK');
  } catch (error) {
    console.error('❌ Ошибка обработки уведомления:', error);
    res.status(500).send('Internal Server Error');
  }
});

// ===== ТЕСТОВЫЙ ЭНДПОИНТ =====
app.get('/api/test', (req, res) => {
  res.json({ 
    status: 'ok', 
    message: 'Сервер уведомлений работает!',
    time: new Date().toISOString()
  });
});

// ===== ЭНДПОИНТ ДЛЯ ПРОВЕРКИ БАЛАНСА (ОПЦИОНАЛЬНО) =====
app.get('/api/balance/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    const balanceRef = db.ref(`balances/${userId}`);
    const balanceSnapshot = await balanceRef.once('value');
    const balance = balanceSnapshot.val() || 0;
    
    res.json({ userId, balance });
  } catch (error) {
    console.error('Ошибка получения баланса:', error);
    res.status(500).json({ error: error.message });
  }
});

const PORT = process.env.PORT || 3001;

app.listen(PORT, () => {
  console.log(`
  🚀 Сервер уведомлений запущен!
  📡 Порт: ${PORT}
  🔗 Тестовый эндпоинт: http://localhost:${PORT}/api/test
  💳 ЮMoney webhook: http://localhost:${PORT}/api/yoomoney-notification
  `);
});