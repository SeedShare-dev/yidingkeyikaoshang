package com.kaogong.app;

import android.content.Context;
import android.content.res.AssetManager;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.util.Base64;
import android.webkit.JavascriptInterface;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;

/**
 * 原生 SQLite 同步桥（替代 sql.js + WASM 整体加载题库）：
 * - 首次启动把 assets 中 136MB 题库流式复制到应用私有目录（此后跳过），以只读方式打开；
 * - 通过 addJavascriptInterface 暴露同步查询（open/all/get），JS 侧同步拿到 JSON；
 * - 题库不再进入 WebView JS 堆，首启内存峰值从 ~270MB 降到几十 MB，低端机不再白屏/OOM；
 * - images.db（公式图）由同一桥按 SQL 内容路由，blob 列以 {"__b64": "..."} 包装返回，
 *   JS 适配层还原为 Uint8Array，与 sql.js 的 getAsObject 结构一致，上层代码零改动。
 *
 * 线程模型：@JavascriptInterface 方法运行在 Chromium JavaBridge 线程（非 UI 线程），
 * SQLiteDatabase 连接线程安全；JS 单线程同步调用，无并发问题。
 */
public class NativeDbBridge {

    private final Context context;
    private SQLiteDatabase tikuDb;
    private SQLiteDatabase imagesDb;
    private SQLiteDatabase graphicsDb;

    public NativeDbBridge(Context context) {
        this.context = context;
    }

    /** 初始化：复制 assets 题库到私有目录并打开只读连接。返回 "ok" 或错误信息。 */
    @JavascriptInterface
    public String open() {
        try {
            openIfNeeded();
            return "ok";
        } catch (Throwable t) {
            return "error: " + t.getMessage();
        }
    }

    private void openIfNeeded() throws Exception {
        if (tikuDb == null || !tikuDb.isOpen()) {
            File f = copyAssetIfNeeded("public/app-assets/tiku_app.db", "tiku_app.db");
            tikuDb = SQLiteDatabase.openDatabase(f.getAbsolutePath(), null,
                    SQLiteDatabase.OPEN_READONLY | SQLiteDatabase.NO_LOCALIZED_COLLATORS);
        }
        if (imagesDb == null || !imagesDb.isOpen()) {
            File f = copyAssetIfNeeded("public/app-assets/images.db", "images.db");
            imagesDb = SQLiteDatabase.openDatabase(f.getAbsolutePath(), null,
                    SQLiteDatabase.OPEN_READONLY | SQLiteDatabase.NO_LOCALIZED_COLLATORS);
        }
    }

    /** 多行查询：返回 JSON 数组字符串。 */
    @JavascriptInterface
    public String all(String sql, String paramsJson) {
        try {
            openIfNeeded();
            SQLiteDatabase d = pickDb(sql);
            if (d == null) return "[]"; // 图形库缺失：返回空数组，前端回退联网/占位
            return queryRows(d, sql, parseParams(paramsJson)).toString();
        } catch (Throwable t) {
            return errorJson(t);
        }
    }

    /** 单行查询：返回 JSON 对象字符串；未命中返回 "null"。 */
    @JavascriptInterface
    public String get(String sql, String paramsJson) {
        try {
            openIfNeeded();
            SQLiteDatabase d = pickDb(sql);
            if (d == null) return "null";
            JSONArray rows = queryRows(d, sql, parseParams(paramsJson));
            return rows.length() > 0 ? rows.get(0).toString() : "null";
        } catch (Throwable t) {
            return errorJson(t);
        }
    }

    /** 按 SQL 内容路由到对应库（graphic_images → graphics.db，images → images.db，其余 → tiku_app.db）。 */
    private SQLiteDatabase pickDb(String sql) {
        String s = sql == null ? "" : sql;
        if (s.contains("graphic_images")) { ensureGraphicsDb(); return graphicsDb; }
        boolean images = s.contains("FROM images") || s.contains("from images");
        return images ? imagesDb : tikuDb;
    }

    /**
     * 图形库（可选资源 graphics.db：图推/图表真题图片，WebP 压缩）：
     * 懒加载 + 失败降级——资源缺失时返回 null，前端自动回退到联网/占位，不影响其它功能。
     */
    private void ensureGraphicsDb() {
        if (graphicsDb != null && graphicsDb.isOpen()) return;
        try {
            File f = copyAssetIfNeeded("public/app-assets/graphics.db", "graphics.db");
            graphicsDb = SQLiteDatabase.openDatabase(f.getAbsolutePath(), null,
                    SQLiteDatabase.OPEN_READONLY | SQLiteDatabase.NO_LOCALIZED_COLLATORS);
        } catch (Throwable t) {
            graphicsDb = null;
        }
    }

    private JSONArray queryRows(SQLiteDatabase db, String sql, String[] args) throws org.json.JSONException {
        JSONArray rows = new JSONArray();
        try (Cursor c = db.rawQuery(sql, args)) {
            int n = c.getColumnCount();
            String[] cols = c.getColumnNames();
            while (c.moveToNext()) {
                JSONObject row = new JSONObject();
                for (int i = 0; i < n; i++) {
                    row.put(cols[i], colValue(c, i));
                }
                rows.put(row);
            }
        }
        return rows;
    }

    private Object colValue(Cursor c, int i) {
        switch (c.getType(i)) {
            case Cursor.FIELD_TYPE_INTEGER:
                return c.getLong(i);
            case Cursor.FIELD_TYPE_FLOAT:
                return c.getDouble(i);
            case Cursor.FIELD_TYPE_BLOB:
                try {
                    JSONObject o = new JSONObject();
                    o.put("__b64", Base64.encodeToString(c.getBlob(i), Base64.NO_WRAP));
                    return o;
                } catch (Exception e) {
                    return JSONObject.NULL;
                }
            case Cursor.FIELD_TYPE_NULL:
                return JSONObject.NULL;
            default:
                return c.getString(i);
        }
    }

    private String[] parseParams(String json) {
        if (json == null || json.isEmpty() || json.equals("null")) return null;
        try {
            JSONArray arr = new JSONArray(json);
            String[] out = new String[arr.length()];
            for (int i = 0; i < arr.length(); i++) {
                Object v = arr.get(i);
                out[i] = v == null || v == JSONObject.NULL ? null : String.valueOf(v);
            }
            return out;
        } catch (Throwable t) {
            return null;
        }
    }

    private String errorJson(Throwable t) {
        String m = t.getMessage() == null ? t.toString() : t.getMessage();
        return "{\"__error\":\"" + m.replace("\\", "\\\\").replace("\"", "\\\"") + "\"}";
    }

    /** 流式复制 assets 文件到私有目录（已存在且非空则跳过；先写 .tmp 再改名，避免半截文件）。 */
    /** 当前 App 的 versionCode（用于判断题库是否需要随升级更新） */
    private int appVersionCode() {
        try {
            return context.getPackageManager().getPackageInfo(context.getPackageName(), 0).versionCode;
        } catch (Throwable t) {
            return 0;
        }
    }

    private File copyAssetIfNeeded(String assetPath, String name) throws Exception {
        File dir = new File(context.getFilesDir(), "db");
        if (!dir.exists() && !dir.mkdirs()) throw new RuntimeException("无法创建数据库目录");
        File target = new File(dir, name);
        File verFile = new File(dir, name + ".ver");
        String want = String.valueOf(appVersionCode());
        if (target.exists() && target.length() > 0) {
            String have = "";
            try (InputStream vin = new java.io.FileInputStream(verFile)) {
                byte[] vb = new byte[32];
                int vn = vin.read(vb);
                if (vn > 0) have = new String(vb, 0, vn, "UTF-8").trim();
            } catch (Throwable ignored) { }
            // 版本号一致才复用；升级后自动重拷（否则旧题库一直沿用，新学科/新标签不生效）
            if (want.equals(have)) return target;
        }
        File tmp = new File(dir, name + ".tmp");
        AssetManager am = context.getAssets();
        try (InputStream in = am.open(assetPath); FileOutputStream out = new FileOutputStream(tmp)) {
            byte[] buf = new byte[256 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        }
        if (!tmp.renameTo(target)) {
            if (tmp.exists()) tmp.delete();
            throw new RuntimeException("题库文件就位失败: " + name);
        }
        try (FileOutputStream vo = new FileOutputStream(verFile)) {
            vo.write(want.getBytes("UTF-8"));
        } catch (Throwable ignored) { }
        return target;
    }

    /**
     * 把一段文本保存到「下载」目录（系统文件管理器/通知栏可见）。
     * 返回值为保存路径；失败返回 error: 前缀说明。
     */
    @JavascriptInterface
    public String saveText(String filename, String content) {
        try {
            String safeName = String.valueOf(filename == null ? "kaogong-backup.json" : filename)
                    .replaceAll("[^\\w.\\-\\u4e00-\\u9fa5]", "_");
            byte[] bytes = String.valueOf(content == null ? "" : content).getBytes("UTF-8");
            if (android.os.Build.VERSION.SDK_INT >= 29) {
                android.content.ContentValues cv = new android.content.ContentValues();
                cv.put(android.provider.MediaStore.MediaColumns.DISPLAY_NAME, safeName);
                cv.put(android.provider.MediaStore.MediaColumns.MIME_TYPE, "application/json");
                cv.put(android.provider.MediaStore.MediaColumns.RELATIVE_PATH, android.os.Environment.DIRECTORY_DOWNLOADS);
                android.net.Uri uri = context.getContentResolver().insert(
                        android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                if (uri == null) return "error: 无法写入下载目录";
                try (java.io.OutputStream os = context.getContentResolver().openOutputStream(uri)) {
                    os.write(bytes);
                    os.flush();
                }
                return new File(android.os.Environment.DIRECTORY_DOWNLOADS, safeName).getAbsolutePath();
            }
            File dir = android.os.Environment.getExternalStoragePublicDirectory(android.os.Environment.DIRECTORY_DOWNLOADS);
            if (!dir.exists()) dir.mkdirs();
            File out = new File(dir, safeName);
            try (FileOutputStream fo = new FileOutputStream(out)) {
                fo.write(bytes);
            }
            return out.getAbsolutePath();
        } catch (Throwable t) {
            return "error: " + t.getMessage();
        }
    }
}
