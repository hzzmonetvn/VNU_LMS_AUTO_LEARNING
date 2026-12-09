# Tool tự động đánh dấu hoàn thành các môn học trong `lms.vnu.edu.vn`
## Chạy trên Web:

**Website:** https://hzzmonetvn.github.io/VNU_LMS_AUTO_LEARNING/

**Google Colab:** https://colab.research.google.com/drive/1JjBR3f0fruymeVoXntm9mjVzhL-3PcIC?usp=sharing

1. Mở website, nhập MSSV (repo hiện giả định username và password LMS giống nhau), bấm **Đăng nhập LMS**.
2. Chọn `all` hoặc classId, thời lượng `learnTime` tính bằng giây, số request đồng thời. **Lưu ý nên kiểm tra timerequest của chương/bài học để đặt thời gian**
3. Chọn **Xem lớp**, **Kiểm tra còn thiếu**, **Tick ngay**, hoặc **Thử (không ghi)**. Kết quả hiển thị ngay trong nhật ký bên dưới. Có tùy chọn ghi đè `learnTime` cho cả mục đã hoàn thành.
4. Bấm **Đăng xuất** để xóa token khỏi bộ nhớ của trang. Tải lại tab cũng xóa phiên.

---

Credit: **HzzMonet** · Donate: https://hzzmonet.io.vn/posts/donate

---

## 1. Lấy token (1 lần)

1. Mở Chrome, đăng nhập `https://lms.vnu.edu.vn`
2. F12 → tab **Application** → **Local Storage** → `https://lms.vnu.edu.vn`
3. Tìm key **`MSTOKEN`**, copy toàn bộ giá trị (một chuỗi rất dài, dạng `xxx.yyy.zzz`)

Token sống khoảng **1 ngày**. Hết hạn thì tool báo `401` — copy lại MSTOKEN mới, chạy tiếp.

Đưa token vào bằng 1 trong 3 cách:

```bash
# a) biến môi trường
export MSTOKEN="eyJhbGci..."

# b) file token.txt cùng thư mục
echo "eyJhbGci..." > token.txt

# c) truyền trực tiếp
node tick.js classes --token "eyJhbGci..."
```

---

## 2. Chạy

```bash
node tick.js classes                       # liệt kê lớp của bạn
node tick.js scan                          # xem còn bao nhiêu item chưa "hoàn thành"
node tick.js scan --class all              # tất cả các lớp
node tick.js run                           # tick tất cả các lớp
node tick.js run --class <classId|link>    # chỉ tick 1 lớp
node tick.js run --dry-run                 # thử: chỉ in ra, không ghi gì lên server
node tick.js run --only "bai giang"        # chỉ tick item có tên chứa từ khoá
node tick.js run --time 120                # learnTime gửi lên (giây), mặc định 60
node tick.js run --concurrency 4           # số request song song
node tick.js run --class all --verbose     # in từng request
node tick.js run --class all --json        # xuất báo cáo JSON
```

`--class` nhận: `all`, classId, hoặc dán nguyên link `/learn/lop-hoc-chi-tiet/<id>` vào cũng được.

Mỗi lần chạy tool ghi rõ từng item: `+` là tick được, `x` là server từ chối (kèm lý do),
cuối cùng **kiểm tra lại bằng dữ liệu thật lấy về từ server** (không tự khen suông).

---

## 3. Giao diện web + API (cho VPS chạy hàng loạt)

```bash
node tick.js serve --port 4321                 # mở http://localhost:4321
node tick.js serve --port 4321 --key mysecret  # yêu cầu header x-api-key
```

Trên VPS:

```bash
MSTOKEN="eyJhbGci..." nohup node tick.js serve --port 4321 --key mysecret &
```

API:

```bash
# danh sách lớp
curl -s http://IP:4321/api/classes -H "x-api-key: mysecret"

# kiểm tra còn thiếu gì
curl -s -X POST http://IP:4321/api/scan -H "x-api-key: mysecret" \
  -H "content-type: application/json" -d '{"class":"all"}'

# tick
curl -s -X POST http://IP:4321/api/tick -H "x-api-key: mysecret" \
  -H "content-type: application/json" \
  -d '{"class":"all","time":60,"concurrency":4,"dryRun":false}'
```

Body của `/api/tick`: `class` (all | id | link), `time`, `concurrency`, `only`, `dryRun`.


Docker:

```bash
docker build -t lms-autotick .
docker run -d -p 4321:4321 -e MSTOKEN="eyJhbGci..." -e API_KEY=mysecret lms-autotick
```

---

## 4. Cách nó nói chuyện với LMS

| Việc | Gọi cái gì |
|---|---|
| Danh sách lớp | `POST /LmsClass/search` (fallback: `GET /LmsClass/FeGetClassList`) |
| classUserId + tiến độ hiện tại | `GET /LmsClass/FrUserJoinClassNew/{classId}` |
| Cây nội dung của lớp | `GET /LmsClassContent/frGetByClassId/{classId}` |
| Đánh dấu hoàn thành | `POST /LmsClassUserLearning` (fallback: `PUT /LmsClassContent/ConfirmContent`) |

Lưu ý đã xử lý trong code:

- `frGetByClassId` **có lúc trả về nội dung của toàn bộ các lớp** (server ignore tham số) → tool tự lọc lại theo `classId` trước khi tick. Không lọc là tick lan sang lớp khác.
- Item đã hoàn thành thì không ghi lại (không spam server, không đổi `learnTime` cũ xuống thấp).
- `learnTime` chỉ tăng, không giảm.
- Có `id` cũ thì gửi kèm → server update đúng bản ghi thay vì tạo bản ghi trùng.

---

## 5. Cái gì tool này **không** làm

- Không làm bài thi / quiz (bài thi phải có lượt làm bài thật, server chặn — tool sẽ báo `x` chứ không giả).
- Không sửa điểm, không sửa `score`, `isPassed` của bài đã chấm.
- Không đăng nhập hộ, không lưu mật khẩu của bạn. Chỉ dùng token bạn dán vào.

Dùng cho tài khoản của chính bạn.

---

## 6. Lỗi thường gặp

| Log | Nghĩa | Xử lý |
|---|---|---|
| `401 / token hết hạn` | Token quá 1 ngày | Copy lại `MSTOKEN` |
| `khong tim thay lop nao` | Token của tài khoản không có lớp (hoặc là token tài khoản khác) | Kiểm tra đúng tài khoản |
| `khong lay duoc classUserId` | Tài khoản chưa vào lớp đó | Vào lớp bằng web 1 lần rồi chạy lại |
| `EXAM_REQUIRED` / `bai thi phai lam bai truoc` | Bài thi cần lượt làm thật | Làm bài thi bằng tay |
| `het thoi gian cho` | Mạng chậm / server chậm | Chạy lại, giảm `--concurrency` |
