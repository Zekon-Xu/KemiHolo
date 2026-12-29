package com.xiaomi.xms.wearable;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.os.IBinder;
import android.os.IInterface;
import android.os.RemoteException;
import android.os.SystemClock;
import android.util.ArrayMap;

import com.xiaomi.xms.wearable.message.IMessageListener;
import com.xiaomi.xms.wearable.message.OnMessageReceivedListener;
import com.xiaomi.xms.wearable.node.DataItem;
import com.xiaomi.xms.wearable.node.DataSubscribeResult;
import com.xiaomi.xms.wearable.node.IDataListener;
import com.xiaomi.xms.wearable.node.OnDataChangedListener;
import com.xiaomi.xms.wearable.service.OnServiceConnectionListener;

import java.lang.reflect.InvocationHandler;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.LinkedList;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

public class ApiClient {
    public static final String ACTION_XMS_WEARABLE_SERVICE = "com.xiaomi.wearable.XMS_WEARABLE_SERVICE";
    private static final String[] CANDIDATE_PACKAGES = new String[]{
            "com.mi.health",
            "com.xiaomi.wearable",
            "hk.xiaomi.wearable"
    };

    private static volatile ApiClient instance;
    public final IWearableInterface proxyHandle;
    public final IDataListener dataListener;
    public final IMessageListener messageListenerStub;
    public final ArrayMap<Integer, OnDataChangedListener> onDataChangedListener = new ArrayMap<>();
    public final List<OnServiceConnectionListener> onServiceConnectionListener = new CopyOnWriteArrayList<>();
    public final ServiceConnection connection;
    private final LinkedList<InvokeInfo> worklist = new LinkedList<>();
    private final Context context;
    public volatile IWearableInterface wearableInterface;
    public volatile OnMessageReceivedListener onMessageReceivedListener;
    public volatile IMessageListener activeMessageListenerStub;
    public volatile boolean isBind;
    public volatile long lastBindAttemptMs;
    public volatile String boundHostPackage = "";

    public ApiClient(Context context) {
        this.context = context.getApplicationContext();
        this.connection = new ServiceConnection() {
            @Override
            public void onBindingDied(ComponentName name) {
                handleServiceLost(true);
            }

            @Override
            public void onNullBinding(ComponentName name) {
                handleServiceLost(false);
            }

            @Override
            public void onServiceConnected(ComponentName name, IBinder service) {
                IWearableInterface iWearableInterface = null;
                if (service != null) {
                    IInterface iInterface = service.queryLocalInterface(IWearableInterface.DESCRIPTOR);
                    iWearableInterface = (iInterface instanceof IWearableInterface)
                            ? (IWearableInterface) iInterface
                            : IWearableInterface.Stub.asInterface(service);
                }
                wearableInterface = iWearableInterface;
                isBind = false;
                if (name != null && name.getPackageName() != null) {
                    boundHostPackage = name.getPackageName();
                }
                for (OnServiceConnectionListener listener : onServiceConnectionListener) {
                    try {
                        listener.onServiceConnected();
                    } catch (Throwable ignored) {
                    }
                }
                if (iWearableInterface != null) {
                    List<InvokeInfo> pending;
                    synchronized (worklist) {
                        pending = new ArrayList<>(worklist);
                        worklist.clear();
                    }
                    for (InvokeInfo invokeInfo : pending) {
                        try {
                            invokeInfo.target.invoke(iWearableInterface, invokeInfo.args);
                        } catch (IllegalAccessException | InvocationTargetException ignored) {
                        }
                    }
                    try {
                        iWearableInterface.setServiceConnectedListener(new IServiceConnectedListener.Stub() {
                        });
                    } catch (RemoteException ignored) {
                    }
                }
            }

            @Override
            public void onServiceDisconnected(ComponentName name) {
                wearableInterface = null;
                isBind = false;
                boundHostPackage = "";
                synchronized (worklist) {
                    worklist.clear();
                }
                for (OnServiceConnectionListener listener : onServiceConnectionListener) {
                    try {
                        listener.onServiceDisconnected();
                    } catch (Throwable ignored) {
                    }
                }
            }
        };
        this.messageListenerStub = new IMessageListener.Stub() {
            @Override
            public void onMessageReceived(String nodeId, byte[] message) throws RemoteException {
                OnMessageReceivedListener active = onMessageReceivedListener;
                if (active != null) {
                    active.onMessageReceived(nodeId, message);
                }
            }
        };
        this.dataListener = new IDataListener.Stub() {
            @Override
            public void onDataChanged(String command, DataItem item, Bundle bundle) throws RemoteException {
                if (item == null || bundle == null) {
                    return;
                }
                int type = item.getType();
                OnDataChangedListener listener = onDataChangedListener.get(type);
                if (listener != null) {
                    DataSubscribeResult subscribeResult = new DataSubscribeResult();
                    if (type == DataItem.ITEM_CONNECTION.getType()) {
                        int connInt = bundle.getInt(DataItem.KEY_CONNECTION_STATUS, -1);
                        if (connInt < 0) {
                            connInt = bundle.getBoolean(DataItem.KEY_CONNECTION_STATUS, false) ? 1 : 0;
                        }
                        subscribeResult.setConnectedStatus(connInt);
                    } else if (type == DataItem.ITEM_CHARGING.getType()) {
                        subscribeResult.setChargingStatus(bundle.getInt(DataItem.KEY_CHARGING_STATUS, 0));
                    } else if (type == DataItem.ITEM_SLEEP.getType()) {
                        subscribeResult.setSleepStatus(bundle.getInt(DataItem.KEY_SLEEP_STATUS, 0));
                    } else if (type == DataItem.ITEM_WEARING.getType()) {
                        subscribeResult.setWearingStatus(bundle.getInt(DataItem.KEY_WEARING_STATUS, 0));
                    }
                    listener.onDataChanged(command, item, subscribeResult);
                }
            }
        };
        this.proxyHandle = (IWearableInterface) Proxy.newProxyInstance(
                IWearableInterface.class.getClassLoader(),
                new Class<?>[]{IWearableInterface.class},
                new InvocationHandler() {
                    @Override
                    public Object invoke(Object proxy, Method method, Object[] args) throws Throwable {
                        if (!isServiceConnected() && !isBind) {
                            openService();
                        }
                        if (!isServiceConnected() && isBind) {
                            synchronized (worklist) {
                                if (worklist.size() < 32) {
                                    worklist.addLast(new InvokeInfo(method, args));
                                }
                                return null;
                            }
                        }
                        IWearableInterface target = wearableInterface;
                        return target == null ? null : method.invoke(target, args);
                    }
                }
        );
        openService();
    }

    private void handleServiceLost(boolean shouldRebind) {
        wearableInterface = null;
        try {
            context.unbindService(connection);
        } catch (Throwable ignored) {
        }
        isBind = false;
        boundHostPackage = "";
        synchronized (worklist) {
            worklist.clear();
        }
        for (OnServiceConnectionListener listener : onServiceConnectionListener) {
            try {
                listener.onServiceDisconnected();
            } catch (Throwable ignored) {
            }
        }
        if (shouldRebind) {
            openService();
        }
    }

    public static ApiClient getInstance(Context context) {
        if (instance == null) {
            synchronized (ApiClient.class) {
                if (instance == null) {
                    instance = new ApiClient(context);
                }
            }
        }
        return instance;
    }

    public boolean isServiceConnected() {
        IWearableInterface iface = wearableInterface;
        if (iface == null) {
            return false;
        }
        IBinder binder = iface.asBinder();
        if (binder != null && !binder.isBinderAlive()) {
            wearableInterface = null;
            return false;
        }
        return true;
    }

    public synchronized boolean forceReconnectService() {
        wearableInterface = null;
        try {
            this.context.unbindService(this.connection);
        } catch (Throwable ignored) {
        }
        this.isBind = false;
        this.boundHostPackage = "";
        return openService();
    }

    public synchronized boolean forceRebindService() {
        if (isServiceConnected()) {
            return true;
        }
        wearableInterface = null;
        try {
            this.context.unbindService(this.connection);
        } catch (Throwable ignored) {
        }
        this.isBind = false;
        return openService();
    }

    public synchronized boolean openService() {
        if (isServiceConnected()) {
            return true;
        }
        wearableInterface = null;
        long now = SystemClock.elapsedRealtime();
        if (this.isBind && (now - this.lastBindAttemptMs > 3500L)) {
            try {
                this.context.unbindService(this.connection);
            } catch (Throwable ignored) {
            }
            this.isBind = false;
        }
        if (!this.isBind) {
            PackageManager pm = this.context.getPackageManager();
            for (String pkg : CANDIDATE_PACKAGES) {
                try {
                    Intent intent = new Intent(ACTION_XMS_WEARABLE_SERVICE);
                    intent.setPackage(pkg);
                    boolean resolvable = pm.resolveService(intent, 0) != null;
                    if (!resolvable) {
                        try {
                            resolvable = pm.getPackageInfo(pkg, 0) != null;
                        } catch (Throwable ignored) {
                            resolvable = false;
                        }
                    }
                    if (!resolvable) {
                        continue;
                    }
                    this.lastBindAttemptMs = now;
                    this.isBind = this.context.bindService(intent, this.connection, Context.BIND_AUTO_CREATE);
                    if (this.isBind) {
                        this.boundHostPackage = pkg;
                        return true;
                    }
                } catch (Throwable ignored) {
                    this.isBind = false;
                }
            }
            return false;
        }
        return true;
    }

    public static class InvokeInfo {
        public final Method target;
        public final Object[] args;

        public InvokeInfo(Method target, Object[] args) {
            this.target = target;
            this.args = args;
        }
    }
}
