package com.xiaomi.xms.wearable.auth;

import android.content.Context;
import android.os.RemoteException;

import com.xiaomi.xms.wearable.BaseApi;
import com.xiaomi.xms.wearable.Status;

public class AuthApi extends BaseApi {
    public AuthApi(Context context) {
        super(context);
    }

    public void checkPermission(String id, Permission permission, Callback<Boolean> callback) {
        try {
            apiClient.proxyHandle.checkPermission(id, permission, new IPermissionCheckCallback.Stub() {
                @Override
                public void onPermissionGranted(boolean result) throws RemoteException {
                    if (callback != null) {
                        callback.onSuccess(result);
                    }
                }

                @Override
                public void onFailure(Status status) throws RemoteException {
                    if (callback != null) {
                        callback.onFailure(status);
                    }
                }
            });
        } catch (Throwable e) {
            if (callback != null) {
                callback.onFailure(Status.RESULT_DISCONNECTED);
            }
        }
    }

    public void checkPermissions(String id, Permission[] permissions, Callback<Boolean[]> callback) {
        try {
            apiClient.proxyHandle.checkPermissions(id, permissions, new IPermissionsCheckCallback.Stub() {
                @Override
                public void onPermissionGranted(boolean[] result) throws RemoteException {
                    int len = result == null ? 0 : result.length;
                    Boolean[] tmp = new Boolean[len];
                    for (int i = 0; i < len; i++) {
                        tmp[i] = result[i];
                    }
                    if (callback != null) {
                        callback.onSuccess(tmp);
                    }
                }

                @Override
                public void onFailure(Status status) throws RemoteException {
                    if (callback != null) {
                        callback.onFailure(status);
                    }
                }
            });
        } catch (Throwable e) {
            if (callback != null) {
                callback.onFailure(Status.RESULT_DISCONNECTED);
            }
        }
    }

    public void requestPermission(String id, Permission[] permissions, Callback<Permission[]> callback) {
        try {
            apiClient.proxyHandle.requestPermission(id, permissions, new IPermissionCallback.Stub() {
                @Override
                public void onPermissionGranted(Permission[] result) throws RemoteException {
                    if (callback != null) {
                        callback.onSuccess(result);
                    }
                }

                @Override
                public void onFailure(Status status) throws RemoteException {
                    if (callback != null) {
                        callback.onFailure(status);
                    }
                }
            });
        } catch (Throwable e) {
            if (callback != null) {
                callback.onFailure(Status.RESULT_DISCONNECTED);
            }
        }
    }
}
