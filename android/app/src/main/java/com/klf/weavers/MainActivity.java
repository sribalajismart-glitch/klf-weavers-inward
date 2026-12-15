package com.klf.weavers;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(KlfNative.class); // must be before super.onCreate
        registerPlugin(BtPrinterPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
