import { createLmsClient, parseTime, parseConcurrency, classIdFromUrl } from './lms.mjs';
const $ = id => document.getElementById(id);
const log = $('log');
const status = $('stat');
const session = $('session');
let busy = false, messages = 0;

function line(type, message) {
  if (messages++ === 0) log.replaceChildren();
  const item = document.createElement('div');
  if (type) item.className = type;
  item.textContent = message;
  log.append(item);
  log.scrollTop = log.scrollHeight;
}
function setBusy(value) {
  busy = value;
  document.querySelectorAll('button').forEach(button => {
    if (button.id !== 'clear-log') button.disabled = value;
  });
  if (value) status.textContent = 'đang xử lý...';
}
const client = createLmsClient({ onEvent: e => line(e.type, e.message) });
function updateSession() {
  session.textContent = client.hasSession() ? 'Đã đăng nhập (trong tab)' : 'Chưa đăng nhập';
}
async function action(fn) {
  if (busy) return;
  messages = 0;
  setBusy(true);
  try {
    await fn();
    status.textContent = 'xong';
  } catch (error) {
    line('bad', 'Lỗi: ' + (error.message || String(error)));
    status.textContent = 'lỗi';
  } finally {
    setBusy(false);
    updateSession();
  }
}
$('login').addEventListener('click', () => action(async () => {
  const input = $('msv'), msv = input.value.trim();
  if (!msv) throw new Error('Vui lòng nhập MSSV.');
  try {
    await client.login(msv);
  } finally {
    input.value = '';
  }
}));
$('logout').addEventListener('click', () => {
  client.forget();
  $('msv').value = '';
  updateSession();
  messages = 0;
  line('dim', 'Đã đăng xuất và xóa token khỏi bộ nhớ trang.');
});
$('toggle-msv').addEventListener('click', () => {
  $('msv').type = $('msv').type === 'password' ? 'text' : 'password';
});
$('msv').addEventListener('keydown', e => { if (e.key === 'Enter') $('login').click(); });
$('clear-log').addEventListener('click', () => {
  messages = 0;
  log.textContent = 'Chưa chạy gì.';
});
function readSettings() {
  const classSelector = classIdFromUrl($('cls').value.trim() || 'all');
  const time = $('time').value.trim();
  parseTime(time);
  const concurrency = parseConcurrency($('conc').value.trim());
  return { classSelector, time, concurrency, force: $('force').checked };
}
async function processMode(mode) {
  const settings = readSettings();
  if (!client.hasSession()) throw new Error('Hãy đăng nhập LMS trước.');
  line('dim', '> ' + ({
    classes: 'Xem lớp',
    scan: 'Kiểm tra còn thiếu',
    'time-check': 'Kiểm tra time request',
    run: 'Tick ngay',
    'dry-run': 'Thử (không ghi)'
  })[mode]);
  if (mode === 'classes') {
    const classes = await client.classes();
    for (const cls of classes) {
      line('', cls.title + '  ' + (cls.code || '') + '  ' + cls.id);
    }
    line('ok', 'TỔNG: ' + classes.length + ' lớp.');
  } else if (mode === 'scan' || mode === 'time-check') {
    const result = await client.scan(settings.classSelector);
    const formatSeconds = value => {
      if (value === null || value === undefined) return 'chưa có dữ liệu (0 giây)';
      const seconds = Number(value);
      if (!Number.isFinite(seconds)) return 'không hợp lệ';
      return seconds + ' giây (' + (seconds / 60).toFixed(2) + ' phút)';
    };
    const formatRequired = (requiredTime, timeFields) => {
      if (requiredTime && Number.isFinite(Number(requiredTime.value))) {
        const seconds = Number(requiredTime.value);
        if (seconds === 0) return '0 giây (không giới hạn) [' + requiredTime.field + ']';
        return seconds + ' giây (' + (seconds / 60).toFixed(2) + ' phút) [' + requiredTime.field + ']';
      }
      if (timeFields && timeFields.length) {
        return timeFields[0].value + ' [' + timeFields[0].field + ']';
      }
      return 'chưa có dữ liệu';
    };
    let fieldsFound = 0;
    for (const cls of result.classes) {
      line('', '== ' + cls.title + ': ' + cls.done + '/' + cls.total +
        ' xong, còn ' + cls.pending.length);
      for (const item of cls.items) {
        const state = item.done ? '[ĐÃ XONG]' : '[CHƯA XONG]';
        const style = item.done ? 'ok' : 'dim';
        line(style, '  ' + state + ' ' + item.path +
          ' | Cần thiết: ' + formatRequired(item.requiredTime, item.timeFields) +
          ' | Đã học: ' + formatSeconds(item.recordedSeconds));
        if (mode === 'time-check') {
          if (item.timeFields.length) {
            fieldsFound += item.timeFields.length;
            for (const field of item.timeFields) {
              line('dim', '    API ' + field.field + ': ' + field.value +
                ' (đơn vị/ý nghĩa chưa được xác nhận)');
            }
          } else {
            line('dim', '    Không tìm thấy trường thời lượng trong dữ liệu nội dung.');
          }
        }
      }
    }
    if (mode === 'time-check') {
      if (!fieldsFound) {
        line('dim', 'Không thấy trường thời lượng rõ ràng từ API hiện có. Không thể khẳng định mức thời gian tối thiểu.');
      } else {
        line('dim', 'Các trường trên chỉ là dữ liệu API; chưa được xác nhận là thời gian bắt buộc để hoàn thành.');
      }
      line('ok', 'Chỉ đọc thông tin. Không gửi request thay đổi trạng thái học tập.');
    }
    if (result.unknown.length) line('bad', 'Không tìm thấy lớp: ' + result.unknown.join(', '));
  } else {
    const dryRun = mode === 'dry-run';
    const result = await client.run({ ...settings, dryRun });
    line(result.fail ? 'bad' : 'ok', dryRun
      ? 'THỬ: ' + result.skipped + ' mục có thể xử lý; không ghi dữ liệu.'
      : 'XONG: tick ' + result.ok + ' mục, lỗi ' + result.fail +
        ', gọi API ' + result.calls + ' lần.');
    for (const cls of result.classes) {
      line('dim', '== ' + cls.title + ': đã xong ' +
        cls.alreadyDone + '/' + cls.total + '; tick thêm ' + cls.marked);
      for (const message of cls.errors) line('bad', ' ! ' + message);
    }
    if (result.unknown.length) line('bad', 'Không tìm thấy lớp: ' + result.unknown.join(', '));
  }
}
for (const button of document.querySelectorAll('[data-action]')) {
  button.addEventListener('click', () => action(() => processMode(button.dataset.action)));
}
updateSession();
