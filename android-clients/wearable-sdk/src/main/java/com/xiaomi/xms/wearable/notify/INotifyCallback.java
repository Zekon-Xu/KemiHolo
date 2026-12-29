/*
 * Official Xiaomi XMS Wearable SDK 1.4 AIDL Interface (INotifyCallback)
 */
package com.xiaomi.xms.wearable.notify;

public interface INotifyCallback extends android.os.IInterface {
  public static class Default implements com.xiaomi.xms.wearable.notify.INotifyCallback {
    @Override
    public void onResult(com.xiaomi.xms.wearable.Status status) throws android.os.RemoteException {
    }

    @Override
    public android.os.IBinder asBinder() {
      return null;
    }
  }

  public static abstract class Stub extends android.os.Binder implements com.xiaomi.xms.wearable.notify.INotifyCallback {
    @SuppressWarnings("this-escape")
    public Stub() {
      this.attachInterface(this, DESCRIPTOR);
    }

    public static com.xiaomi.xms.wearable.notify.INotifyCallback asInterface(android.os.IBinder obj) {
      if (obj == null) {
        return null;
      }
      android.os.IInterface iin = obj.queryLocalInterface(DESCRIPTOR);
      if (iin != null && (iin instanceof com.xiaomi.xms.wearable.notify.INotifyCallback)) {
        return (com.xiaomi.xms.wearable.notify.INotifyCallback) iin;
      }
      return new com.xiaomi.xms.wearable.notify.INotifyCallback.Stub.Proxy(obj);
    }

    @Override
    public android.os.IBinder asBinder() {
      return this;
    }

    @Override
    public boolean onTransact(int code, android.os.Parcel data, android.os.Parcel reply, int flags) throws android.os.RemoteException {
      java.lang.String descriptor = DESCRIPTOR;
      if (code >= android.os.IBinder.FIRST_CALL_TRANSACTION && code <= android.os.IBinder.LAST_CALL_TRANSACTION) {
        data.enforceInterface(descriptor);
      }
      if (code == INTERFACE_TRANSACTION) {
        reply.writeString(descriptor);
        return true;
      }
      switch (code) {
        case TRANSACTION_onResult: {
          com.xiaomi.xms.wearable.Status _arg0 = _Parcel.readTypedObject(data, com.xiaomi.xms.wearable.Status.CREATOR);
          this.onResult(_arg0);
          reply.writeNoException();
          break;
        }
        default: {
          return super.onTransact(code, data, reply, flags);
        }
      }
      return true;
    }

    private static class Proxy implements com.xiaomi.xms.wearable.notify.INotifyCallback {
      private final android.os.IBinder mRemote;

      Proxy(android.os.IBinder remote) {
        mRemote = remote;
      }

      @Override
      public android.os.IBinder asBinder() {
        return mRemote;
      }

      public java.lang.String getInterfaceDescriptor() {
        return DESCRIPTOR;
      }

      @Override
      public void onResult(com.xiaomi.xms.wearable.Status status) throws android.os.RemoteException {
        android.os.Parcel _data = android.os.Parcel.obtain();
        android.os.Parcel _reply = android.os.Parcel.obtain();
        try {
          _data.writeInterfaceToken(DESCRIPTOR);
          _Parcel.writeTypedObject(_data, status, 0);
          mRemote.transact(Stub.TRANSACTION_onResult, _data, _reply, 0);
          _reply.readException();
        } finally {
          _reply.recycle();
          _data.recycle();
        }
      }
    }

    static final int TRANSACTION_onResult = (android.os.IBinder.FIRST_CALL_TRANSACTION + 0);
  }

  public static final java.lang.String DESCRIPTOR = "com.xiaomi.xms.wearable.notify.INotifyCallback";

  public void onResult(com.xiaomi.xms.wearable.Status status) throws android.os.RemoteException;

  static class _Parcel {
    static private <T> T readTypedObject(android.os.Parcel parcel, android.os.Parcelable.Creator<T> c) {
      if (parcel.readInt() != 0) {
        return c.createFromParcel(parcel);
      } else {
        return null;
      }
    }

    static private <T extends android.os.Parcelable> void writeTypedObject(android.os.Parcel parcel, T value, int parcelableFlags) {
      if (value != null) {
        parcel.writeInt(1);
        value.writeToParcel(parcel, parcelableFlags);
      } else {
        parcel.writeInt(0);
      }
    }
  }
}
