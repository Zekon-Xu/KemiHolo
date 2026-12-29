/*
 * This file is auto-generated.  DO NOT MODIFY.
 * Using: C:\\Users\\Administrator\\AppData\\Local\\Android\\Sdk\\build-tools\\36.1.0\\aidl.exe -pC:\\Users\\Administrator\\AppData\\Local\\Android\\Sdk\\platforms\\android-36\\framework.aidl -IC:\\Users\\Administrator\\AppData\\Local\\Temp\\kemiholo-aidl-gen\\in -oC:\\Users\\Administrator\\AppData\\Local\\Temp\\kemiholo-aidl-gen\\out C:\\Users\\Administrator\\AppData\\Local\\Temp\\kemiholo-aidl-gen\\in\\com\\xiaomi\\xms\\wearable\\node\\INodeCallback.aidl
 *
 * DO NOT CHECK THIS FILE INTO A CODE TREE (e.g. git, etc..).
 * ALWAYS GENERATE THIS FILE FROM UPDATED AIDL COMPILER
 * AS A BUILD INTERMEDIATE ONLY. THIS IS NOT SOURCE CODE.
 */
package com.xiaomi.xms.wearable.node;
public interface INodeCallback extends android.os.IInterface
{
  /** Default implementation for INodeCallback. */
  public static class Default implements com.xiaomi.xms.wearable.node.INodeCallback
  {
    @Override public void onNodesConnected(java.util.List<com.xiaomi.xms.wearable.node.Node> devices) throws android.os.RemoteException
    {
    }
    @Override public void onFailure(com.xiaomi.xms.wearable.Status status) throws android.os.RemoteException
    {
    }
    @Override
    public android.os.IBinder asBinder() {
      return null;
    }
  }
  /** Local-side IPC implementation stub class. */
  public static abstract class Stub extends android.os.Binder implements com.xiaomi.xms.wearable.node.INodeCallback
  {
    /** Construct the stub and attach it to the interface. */
    @SuppressWarnings("this-escape")
    public Stub()
    {
      this.attachInterface(this, DESCRIPTOR);
    }
    /**
     * Cast an IBinder object into an com.xiaomi.xms.wearable.node.INodeCallback interface,
     * generating a proxy if needed.
     */
    public static com.xiaomi.xms.wearable.node.INodeCallback asInterface(android.os.IBinder obj)
    {
      if ((obj==null)) {
        return null;
      }
      android.os.IInterface iin = obj.queryLocalInterface(DESCRIPTOR);
      if (((iin!=null)&&(iin instanceof com.xiaomi.xms.wearable.node.INodeCallback))) {
        return ((com.xiaomi.xms.wearable.node.INodeCallback)iin);
      }
      return new com.xiaomi.xms.wearable.node.INodeCallback.Stub.Proxy(obj);
    }
    @Override public android.os.IBinder asBinder()
    {
      return this;
    }
    @Override public boolean onTransact(int code, android.os.Parcel data, android.os.Parcel reply, int flags) throws android.os.RemoteException
    {
      java.lang.String descriptor = DESCRIPTOR;
      if (code >= android.os.IBinder.FIRST_CALL_TRANSACTION && code <= android.os.IBinder.LAST_CALL_TRANSACTION) {
        data.enforceInterface(descriptor);
      }
      if (code == INTERFACE_TRANSACTION) {
        reply.writeString(descriptor);
        return true;
      }
      switch (code)
      {
        case TRANSACTION_onNodesConnected:
        {
          java.util.List<com.xiaomi.xms.wearable.node.Node> _arg0;
          _arg0 = data.createTypedArrayList(com.xiaomi.xms.wearable.node.Node.CREATOR);
          this.onNodesConnected(_arg0);
          reply.writeNoException();
          break;
        }
        case TRANSACTION_onFailure:
        {
          com.xiaomi.xms.wearable.Status _arg0;
          _arg0 = _Parcel.readTypedObject(data, com.xiaomi.xms.wearable.Status.CREATOR);
          this.onFailure(_arg0);
          reply.writeNoException();
          break;
        }
        default:
        {
          return super.onTransact(code, data, reply, flags);
        }
      }
      return true;
    }
    private static class Proxy implements com.xiaomi.xms.wearable.node.INodeCallback
    {
      private android.os.IBinder mRemote;
      Proxy(android.os.IBinder remote)
      {
        mRemote = remote;
      }
      @Override public android.os.IBinder asBinder()
      {
        return mRemote;
      }
      public java.lang.String getInterfaceDescriptor()
      {
        return DESCRIPTOR;
      }
      @Override public void onNodesConnected(java.util.List<com.xiaomi.xms.wearable.node.Node> devices) throws android.os.RemoteException
      {
        android.os.Parcel _data = android.os.Parcel.obtain();
        android.os.Parcel _reply = android.os.Parcel.obtain();
        try {
          _data.writeInterfaceToken(DESCRIPTOR);
          _Parcel.writeTypedList(_data, devices, 0);
          boolean _status = mRemote.transact(Stub.TRANSACTION_onNodesConnected, _data, _reply, 0);
          _reply.readException();
        }
        finally {
          _reply.recycle();
          _data.recycle();
        }
      }
      @Override public void onFailure(com.xiaomi.xms.wearable.Status status) throws android.os.RemoteException
      {
        android.os.Parcel _data = android.os.Parcel.obtain();
        android.os.Parcel _reply = android.os.Parcel.obtain();
        try {
          _data.writeInterfaceToken(DESCRIPTOR);
          _Parcel.writeTypedObject(_data, status, 0);
          boolean _status = mRemote.transact(Stub.TRANSACTION_onFailure, _data, _reply, 0);
          _reply.readException();
        }
        finally {
          _reply.recycle();
          _data.recycle();
        }
      }
    }
    static final int TRANSACTION_onNodesConnected = (android.os.IBinder.FIRST_CALL_TRANSACTION + 0);
    static final int TRANSACTION_onFailure = (android.os.IBinder.FIRST_CALL_TRANSACTION + 1);
  }
  /** @hide */
  public static final java.lang.String DESCRIPTOR = "com.xiaomi.xms.wearable.node.INodeCallback";
  public void onNodesConnected(java.util.List<com.xiaomi.xms.wearable.node.Node> devices) throws android.os.RemoteException;
  public void onFailure(com.xiaomi.xms.wearable.Status status) throws android.os.RemoteException;
  /** @hide */
  static class _Parcel {
    static private <T> T readTypedObject(
        android.os.Parcel parcel,
        android.os.Parcelable.Creator<T> c) {
      if (parcel.readInt() != 0) {
          return c.createFromParcel(parcel);
      } else {
          return null;
      }
    }
    static private <T extends android.os.Parcelable> void writeTypedObject(
        android.os.Parcel parcel, T value, int parcelableFlags) {
      if (value != null) {
        parcel.writeInt(1);
        value.writeToParcel(parcel, parcelableFlags);
      } else {
        parcel.writeInt(0);
      }
    }
    static private <T extends android.os.Parcelable> void writeTypedList(
        android.os.Parcel parcel, java.util.List<T> value, int parcelableFlags) {
      if (value == null) {
        parcel.writeInt(-1);
      } else {
        int N = value.size();
        int i = 0;
        parcel.writeInt(N);
        while (i < N) {
    writeTypedObject(parcel, value.get(i), parcelableFlags);
          i++;
        }
      }
    }
  }
}
