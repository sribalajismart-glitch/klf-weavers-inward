package com.klf.weavers;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothSocket;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.IOException;
import java.io.OutputStream;
import java.lang.reflect.Method;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.Socket;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.Future;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Minimal Bluetooth Classic (SPP) printer bridge.
 * Works with most 58/80mm ESC/POS receipt printers and TSPL label printers
 * that are paired in Android Bluetooth settings.
 */
@CapacitorPlugin(
    name = "BtPrinter",
    permissions = {
        @Permission(strings = { Manifest.permission.BLUETOOTH_CONNECT }, alias = "bt"),
        @Permission(strings = { Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT }, alias = "scan"),
        @Permission(strings = { Manifest.permission.ACCESS_FINE_LOCATION }, alias = "location")
    }
)
public class BtPrinterPlugin extends Plugin {

    private static final UUID SPP_UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
    private final Map<String, BluetoothSocket> sockets = new HashMap<>();
    private final ExecutorService io = Executors.newSingleThreadExecutor();

    private boolean needsRuntimePermission() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.S;
    }

    private boolean hasPermission() {
        return !needsRuntimePermission() || getPermissionState("bt") == PermissionState.GRANTED;
    }

    private BluetoothAdapter adapter() {
        BluetoothManager bm = (BluetoothManager) getContext().getSystemService(Context.BLUETOOTH_SERVICE);
        return bm != null ? bm.getAdapter() : null;
    }

    // ---------- listPaired ----------
    @PluginMethod
    public void listPaired(PluginCall call) {
        if (!hasPermission()) {
            requestPermissionForAlias("bt", call, "listPermCallback");
            return;
        }
        doList(call);
    }

    @PermissionCallback
    private void listPermCallback(PluginCall call) {
        if (hasPermission()) doList(call);
        else call.reject("Bluetooth permission denied. Allow 'Nearby devices' for KLF Weavers Inward in Android settings.");
    }

    @SuppressLint("MissingPermission")
    private void doList(PluginCall call) {
        BluetoothAdapter a = adapter();
        if (a == null) { call.reject("This phone has no Bluetooth"); return; }
        if (!a.isEnabled()) { call.reject("Bluetooth is OFF. Turn on Bluetooth and try again."); return; }
        JSArray list = new JSArray();
        Set<BluetoothDevice> bonded = a.getBondedDevices();
        if (bonded != null) {
            for (BluetoothDevice d : bonded) {
                JSObject o = new JSObject();
                o.put("name", d.getName() == null ? d.getAddress() : d.getName());
                o.put("address", d.getAddress());
                list.put(o);
            }
        }
        JSObject ret = new JSObject();
        ret.put("devices", list);
        call.resolve(ret);
    }

    // ---------- print ----------
    @PluginMethod
    public void print(PluginCall call) {
        String addr = call.getString("address", "");
        if (addr != null && addr.startsWith("tcp:")) { doPrint(call); return; }
        if (!hasPermission()) {
            requestPermissionForAlias("bt", call, "printPermCallback");
            return;
        }
        doPrint(call);
    }

    @PermissionCallback
    private void printPermCallback(PluginCall call) {
        if (hasPermission()) doPrint(call);
        else call.reject("Bluetooth permission denied");
    }

    private void doPrint(PluginCall call) {
        final String address = call.getString("address");
        final String b64 = call.getString("data");
        if (address == null || address.isEmpty()) { call.reject("No printer selected. Choose a printer in Settings."); return; }
        if (b64 == null) { call.reject("Nothing to print"); return; }
        final byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
        if (address.startsWith("tcp:")) {
            io.execute(() -> {
                try {
                    printTcp(address, bytes);
                    call.resolve();
                } catch (Exception e) {
                    call.reject("Network printer not reachable: " + e.getMessage() + ". Check the printer is ON and on the same Wi-Fi.");
                }
            });
            return;
        }
        io.execute(() -> {
            try {
                writeWithRetry(address, bytes);
                call.resolve();
            } catch (Exception e) {
                call.reject("Printer not reachable: " + e.getMessage() + ". Check the printer is ON and near the phone.");
            }
        });
    }

    private void writeWithRetry(String address, byte[] bytes) throws IOException {
        try {
            write(getSocket(address), bytes);
        } catch (IOException first) {
            closeSocket(address);
            write(getSocket(address), bytes); // one reconnect attempt
        }
    }

    private void write(BluetoothSocket s, byte[] bytes) throws IOException {
        OutputStream out = s.getOutputStream();
        final int chunk = 512; // small chunks keep cheap printers' buffers from overflowing
        for (int i = 0; i < bytes.length; i += chunk) {
            int len = Math.min(chunk, bytes.length - i);
            out.write(bytes, i, len);
            out.flush();
            try { Thread.sleep(15); } catch (InterruptedException ignored) { }
        }
    }

    @SuppressLint("MissingPermission")
    private synchronized BluetoothSocket getSocket(String address) throws IOException {
        BluetoothSocket existing = sockets.get(address);
        if (existing != null && existing.isConnected()) return existing;

        BluetoothAdapter a = adapter();
        if (a == null || !a.isEnabled()) throw new IOException("Bluetooth is OFF");
        BluetoothDevice device = a.getRemoteDevice(address);
        try { a.cancelDiscovery(); } catch (Exception ignored) { }

        BluetoothSocket s = null;
        IOException last = null;
        // 1) secure SPP, 2) insecure SPP, 3) channel-1 fallback used by many cheap printers
        for (int attempt = 0; attempt < 3 && s == null; attempt++) {
            BluetoothSocket tryS = null;
            try {
                if (attempt == 0) tryS = device.createRfcommSocketToServiceRecord(SPP_UUID);
                else if (attempt == 1) tryS = device.createInsecureRfcommSocketToServiceRecord(SPP_UUID);
                else {
                    Method m = device.getClass().getMethod("createRfcommSocket", int.class);
                    tryS = (BluetoothSocket) m.invoke(device, 1);
                }
                tryS.connect();
                s = tryS;
            } catch (Exception e) {
                last = (e instanceof IOException) ? (IOException) e : new IOException(e.getMessage());
                if (tryS != null) { try { tryS.close(); } catch (IOException ignored) { } }
            }
        }
        if (s == null) throw last != null ? last : new IOException("connect failed");
        sockets.put(address, s);
        return s;
    }

    private synchronized void closeSocket(String address) {
        BluetoothSocket s = sockets.remove(address);
        if (s != null) { try { s.close(); } catch (IOException ignored) { } }
    }


    // ---------- Network (Wi-Fi / LAN) printers ----------
    private void printTcp(String address, byte[] bytes) throws IOException {
        String a = address.substring(4);
        int colon = a.lastIndexOf(':');
        String host = colon > 0 ? a.substring(0, colon) : a;
        int port = colon > 0 ? Integer.parseInt(a.substring(colon + 1)) : 9100;
        try (Socket s = new Socket()) {
            s.connect(new InetSocketAddress(host, port), 5000);
            OutputStream out = s.getOutputStream();
            out.write(bytes);
            out.flush();
            try { Thread.sleep(300); } catch (InterruptedException ignored) { }
        }
    }

    private static String phoneIPv4() {
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback()) continue;
                for (InetAddress ia : Collections.list(ni.getInetAddresses())) {
                    if (ia instanceof Inet4Address && ia.isSiteLocalAddress()) return ia.getHostAddress();
                }
            }
        } catch (Exception ignored) { }
        return null;
    }

    @PluginMethod
    public void scanLan(PluginCall call) {
        final String given = call.getString("prefix", "");
        new Thread(() -> {
            String prefix = given;
            String myIp = phoneIPv4();
            if ((prefix == null || prefix.isEmpty()) && myIp != null) prefix = myIp.substring(0, myIp.lastIndexOf('.'));
            if (prefix == null || prefix.isEmpty()) { call.reject("Connect the phone to the office Wi-Fi first"); return; }
            final String pre = prefix;
            final int[] ports = { 9100, 9101, 9102 };
            ExecutorService pool = Executors.newFixedThreadPool(48);
            List<Future<JSObject>> jobs = new ArrayList<>();
            for (int i = 1; i <= 254; i++) {
                final String host = pre + "." + i;
                if (host.equals(myIp)) continue;
                jobs.add(pool.submit((Callable<JSObject>) () -> {
                    for (int port : ports) {
                        try (Socket s = new Socket()) {
                            s.connect(new InetSocketAddress(host, port), 400);
                            JSObject o = new JSObject();
                            o.put("name", "Network printer");
                            o.put("host", host);
                            o.put("port", port);
                            o.put("address", "tcp:" + host + ":" + port);
                            o.put("kind", "lan");
                            return o;
                        } catch (Exception ignored) { }
                    }
                    return null;
                }));
            }
            JSArray list = new JSArray();
            for (Future<JSObject> f : jobs) {
                try { JSObject o = f.get(); if (o != null) list.put(o); } catch (Exception ignored) { }
            }
            pool.shutdownNow();
            JSObject ret = new JSObject();
            ret.put("devices", list);
            ret.put("network", pre + ".0/24");
            call.resolve(ret);
        }).start();
    }

    // ---------- Bluetooth search (unpaired printers nearby) ----------
    private boolean scanAllowed() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) return getPermissionState("scan") == PermissionState.GRANTED;
        return getPermissionState("location") == PermissionState.GRANTED;
    }

    @PluginMethod
    public void discover(PluginCall call) {
        if (!scanAllowed()) {
            requestPermissionForAlias(Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? "scan" : "location", call, "discoverPermCallback");
            return;
        }
        doDiscover(call);
    }

    @PermissionCallback
    private void discoverPermCallback(PluginCall call) {
        if (scanAllowed()) doDiscover(call);
        else call.reject("Permission to find nearby Bluetooth devices was denied. Allow 'Nearby devices' (or Location on older phones) for KLF Weavers Inward in Android settings.");
    }

    @SuppressLint("MissingPermission")
    private void doDiscover(PluginCall call) {
        final BluetoothAdapter a = adapter();
        if (a == null) { call.reject("This phone has no Bluetooth"); return; }
        if (!a.isEnabled()) { call.reject("Bluetooth is OFF. Turn on Bluetooth and try again."); return; }
        final int seconds = Math.max(4, Math.min(20, call.getInt("seconds", 10)));
        final LinkedHashMap<String, JSObject> found = new LinkedHashMap<>();
        final Context ctx = getContext();
        final BroadcastReceiver rx = new BroadcastReceiver() {
            @Override
            public void onReceive(Context c, Intent intent) {
                if (!BluetoothDevice.ACTION_FOUND.equals(intent.getAction())) return;
                BluetoothDevice d = intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
                if (d == null) return;
                JSObject o = new JSObject();
                String name = null;
                try { name = d.getName(); } catch (SecurityException ignored) { }
                o.put("name", name == null ? d.getAddress() : name);
                o.put("address", d.getAddress());
                int bond = BluetoothDevice.BOND_NONE;
                try { bond = d.getBondState(); } catch (SecurityException ignored) { }
                o.put("paired", bond == BluetoothDevice.BOND_BONDED);
                o.put("kind", "bluetooth");
                synchronized (found) { found.put(d.getAddress(), o); }
            }
        };
        if (Build.VERSION.SDK_INT >= 33) ctx.registerReceiver(rx, new IntentFilter(BluetoothDevice.ACTION_FOUND), Context.RECEIVER_EXPORTED);
        else ctx.registerReceiver(rx, new IntentFilter(BluetoothDevice.ACTION_FOUND));
        try { a.cancelDiscovery(); } catch (Exception ignored) { }
        boolean started;
        try { started = a.startDiscovery(); } catch (SecurityException e) { started = false; }
        if (!started) {
            try { ctx.unregisterReceiver(rx); } catch (Exception ignored) { }
            call.reject("Could not start the Bluetooth search. On older phones, turn on Location and try again.");
            return;
        }
        new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(() -> {
            try { a.cancelDiscovery(); } catch (Exception ignored) { }
            try { ctx.unregisterReceiver(rx); } catch (Exception ignored) { }
            JSArray list = new JSArray();
            synchronized (found) { for (JSObject o : found.values()) list.put(o); }
            JSObject ret = new JSObject();
            ret.put("devices", list);
            call.resolve(ret);
        }, seconds * 1000L);
    }

    @PluginMethod
    @SuppressLint("MissingPermission")
    public void pair(PluginCall call) {
        if (!hasPermission()) { requestPermissionForAlias("bt", call, "pairPermCallback"); return; }
        doPair(call);
    }

    @PermissionCallback
    private void pairPermCallback(PluginCall call) {
        if (hasPermission()) doPair(call); else call.reject("Bluetooth permission denied");
    }

    @SuppressLint("MissingPermission")
    private void doPair(PluginCall call) {
        BluetoothAdapter a = adapter();
        String address = call.getString("address");
        if (a == null || address == null) { call.reject("Bluetooth not available"); return; }
        try {
            BluetoothDevice d = a.getRemoteDevice(address);
            if (d.getBondState() == BluetoothDevice.BOND_BONDED) { call.resolve(); return; }
            boolean ok = d.createBond();
            if (ok) call.resolve(); else call.reject("Pairing did not start. Pair it from Android Bluetooth settings (PIN 0000 or 1234).");
        } catch (Exception e) {
            call.reject("Pairing failed: " + e.getMessage());
        }
    }

    @PluginMethod
    public void disconnectAll(PluginCall call) {
        synchronized (this) {
            for (String k : sockets.keySet().toArray(new String[0])) closeSocket(k);
        }
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        synchronized (this) {
            for (String k : sockets.keySet().toArray(new String[0])) closeSocket(k);
        }
        io.shutdown();
    }
}
