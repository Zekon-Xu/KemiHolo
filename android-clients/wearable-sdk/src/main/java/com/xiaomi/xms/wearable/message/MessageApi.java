package com.xiaomi.xms.wearable.message;

import android.content.Context;
import android.os.RemoteException;

import com.xiaomi.xms.wearable.BaseApi;
import com.xiaomi.xms.wearable.Status;

public class MessageApi extends BaseApi {
    public MessageApi(Context context) {
        super(context);
    }

    public void addListener(String id, OnMessageReceivedListener listener, Result<Status> result) {
        try {
            apiClient.onMessageReceivedListener = listener;
            IMessageListener.Stub freshStub = new IMessageListener.Stub() {
                @Override
                public void onMessageReceived(String nodeId, byte[] message) throws RemoteException {
                    OnMessageReceivedListener active = listener != null ? listener : apiClient.onMessageReceivedListener;
                    if (active != null) {
                        active.onMessageReceived(nodeId, message);
                    }
                }
            };
            apiClient.activeMessageListenerStub = freshStub;
            apiClient.proxyHandle.addListener(id, freshStub, new IMessageCallback.Stub() {
                @Override
                public void onMessageSent(Status status) throws RemoteException {
                    if (result != null) {
                        result.onResult(status);
                    }
                }
            });
        } catch (Throwable ignored) {
            if (result != null) {
                result.onResult(Status.RESULT_DISCONNECTED);
            }
        }
    }

    public void removeListener(String id, Result<Status> result) {
        try {
            apiClient.onMessageReceivedListener = null;
            apiClient.proxyHandle.removeListener(id, new IMessageCallback.Stub() {
                @Override
                public void onMessageSent(Status status) throws RemoteException {
                    if (result != null) {
                        result.onResult(status);
                    }
                }
            });
        } catch (Throwable ignored) {
            if (result != null) {
                result.onResult(Status.RESULT_DISCONNECTED);
            }
        }
    }

    public void sendMessage(String id, byte[] data, Result<Status> result) {
        try {
            apiClient.proxyHandle.sendMessage(id, data, new IMessageCallback.Stub() {
                @Override
                public void onMessageSent(Status status) throws RemoteException {
                    if (result != null) {
                        result.onResult(status);
                    }
                }
            });
        } catch (Throwable ignored) {
            if (result != null) {
                result.onResult(Status.RESULT_DISCONNECTED);
            }
        }
    }
}
